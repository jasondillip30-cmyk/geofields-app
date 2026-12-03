import { runReceiptExtractionExclusively } from "@/lib/receipt-extraction-queue";
import { inferCategorySuggestion } from "@/lib/inventory-intelligence";
import { suggestInventoryMatch } from "@/lib/inventory-receipt-intake-match";
import { extractHeaderFields, extractLineCandidates } from "@/lib/inventory-receipt-intake-ocr";
import { OCR_ENRICHMENT_TIMEOUT_MS, extractRawText, normalizeOcrEnrichmentError } from "@/lib/inventory-receipt-intake-ocr-enrichment";
import { containsAny } from "@/lib/inventory-receipt-intake-parse-utils";
import { buildReceiptScanDiagnostics } from "@/lib/inventory-receipt-intake-payload";
import {
  buildEmptyHeaderResult,
  extractQrDataFromReceipt,
  extractQrDataFromRawPayload,
  hasMeaningfulMetadataFromQr,
  listMissingHeaderFields,
  listPresentHeaderFields,
  listReadableHeaderFields,
  mergeHeaderResults,
  resolveExtractionMethod
} from "@/lib/inventory-receipt-intake-qr-pipeline";
import { detectReceiptType, resolveScanStatus } from "@/lib/inventory-receipt-intake-reconcile";
import type {
  InventoryReferenceItem,
  ReceiptExtractionResult,
  ReceiptFieldConfidence,
  ReceiptLineCandidate,
  ReceiptHeaderExtraction,
  ReceiptQrAssistCrop
} from "@/lib/inventory-receipt-intake-types";
import { debugLog } from "@/lib/observability";

export type {
  HeaderExtractionResult,
  InventoryReferenceItem,
  ReceiptCategorySuggestion,
  ReceiptExtractionResult,
  ReceiptFieldConfidence,
  ReceiptFieldConfidenceMap,
  ReceiptFieldReadability,
  ReceiptFieldSource,
  ReceiptFieldSourceMap,
  ReceiptHeaderExtraction,
  ReceiptLineCandidate,
  ReceiptLineConfidence,
  ReceiptLineExtraction,
  ReceiptLineMatchSuggestion,
  ReceiptQrAssistCrop,
  ReceiptQrContentType,
  ReceiptQrDecodeStatus,
  ReceiptQrParseStatus,
  ReceiptQrResult,
  ReceiptQrStages,
  ReceiptScanDiagnostics,
  ReceiptScanFailureStage,
  ReceiptScanStatus,
  ReceiptType,
  ReceiptVerificationLookupStatus
} from "@/lib/inventory-receipt-intake-types";

const qrOcrCompletionFields: Array<keyof ReceiptHeaderExtraction> = [
  "supplierName",
  "tin",
  "vrn",
  "serialNumber",
  "receiptNumber",
  "verificationCode",
  "receiptDate",
  "receiptTime",
  "traReceiptNumber",
  "paymentMethod",
  "taxOffice",
  "subtotal",
  "tax",
  "total",
  "itemCount"
];

type ReceiptPreprocessedImageVariants = {
  primary: {
    buffer: Buffer;
    mimeType: string;
    size: number;
    width: number | null;
    height: number | null;
    preprocessingSteps: string[];
  };
  qrEnhanced: {
    buffer: Buffer;
    mimeType: string;
    size: number;
    width: number | null;
    height: number | null;
    preprocessingSteps: string[];
  } | null;
};

function hasHeaderFieldValue(value: unknown) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0;
  }
  return typeof value === "string" && value.trim().length > 0;
}

function mapLineCandidatesToExtractionLines({
  candidates,
  inventoryItems
}: {
  candidates: ReceiptLineCandidate[];
  inventoryItems: InventoryReferenceItem[];
}) {
  return candidates.map((candidate, index) => {
    const matchSuggestion = suggestInventoryMatch(candidate.description, inventoryItems);
    const category = inferCategorySuggestion({
      name: candidate.description,
      existingItems: inventoryItems.map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category
      }))
    });
    const categoryConfidence: ReceiptFieldConfidence =
      category.confidence === "HIGH"
        ? "HIGH"
        : category.confidence === "MEDIUM"
          ? "MEDIUM"
          : category.confidence === "LOW"
            ? "LOW"
            : "NONE";
    const allowAutoCategorySuggestion = categoryConfidence === "HIGH" || categoryConfidence === "MEDIUM";
    const safeSuggestedCategory = allowAutoCategorySuggestion ? category.suggestedCategory : null;
    const categoryReason = allowAutoCategorySuggestion
      ? category.reason
      : "Category confidence is low. Keep as Uncategorized or confirm manually before creating inventory.";

    return {
      id: `line-${index + 1}`,
      description: candidate.description,
      quantity: candidate.quantity,
      unitPrice: candidate.unitPrice,
      lineTotal: candidate.lineTotal,
      extractionConfidence: candidate.extractionConfidence,
      matchSuggestion,
      categorySuggestion: {
        category: safeSuggestedCategory,
        confidence: categoryConfidence,
        reason: categoryReason
      }
    };
  });
}

/** Block 8 (Scout N1): one receipt scan at a time per instance (src/lib/receipt-extraction-queue.ts). */
export function extractReceiptData(input: Parameters<typeof extractReceiptDataNow>[0]): ReturnType<typeof extractReceiptDataNow> {
  return runReceiptExtractionExclusively(() => extractReceiptDataNow(input));
}

async function extractReceiptDataNow({
  fileBuffer,
  mimeType,
  fileName,
  inventoryItems,
  qrAssistCrop = null,
  preprocessedImages = null,
  debug = false
}: {
  fileBuffer: Buffer;
  mimeType: string;
  fileName: string;
  inventoryItems: InventoryReferenceItem[];
  qrAssistCrop?: ReceiptQrAssistCrop | null;
  preprocessedImages?: ReceiptPreprocessedImageVariants | null;
  debug?: boolean;
}): Promise<ReceiptExtractionResult> {
  const qrResult = await extractQrDataFromReceipt({
    fileBuffer,
    mimeType,
    qrAssistCrop,
    preprocessedImages
  });
  const warnings: string[] = [];
  const verificationLookup = qrResult.stages.verificationLookup;
  const traLookupSucceeded =
    verificationLookup.attempted && verificationLookup.status === "SUCCESS" && verificationLookup.success;
  const traParseSucceeded =
    traLookupSucceeded &&
    (verificationLookup.parsed ||
      verificationLookup.parsedFieldCount > 0 ||
      verificationLookup.parsedLineItemsCount > 0);
  const missingFieldsBeforeOCR = listMissingHeaderFields(qrResult.parsedFields, qrOcrCompletionFields);
  if (process.env.NODE_ENV !== "production") {
    debugLog("[inventory][receipt-intake][merge]", {
      missingFieldsBeforeOCR
    });
  }
  const shouldRunOcrForCompletion = !qrResult.isQrOnlyImage && missingFieldsBeforeOCR.length > 0;
  const shouldRunOcrForReliability =
    !qrResult.isQrOnlyImage &&
    (!qrResult.detected ||
      qrResult.confidence !== "HIGH" ||
      !hasMeaningfulMetadataFromQr(qrResult.parsedFields));
  const shouldRunOcr = shouldRunOcrForCompletion || shouldRunOcrForReliability;
  let extraction: Awaited<ReturnType<typeof extractRawText>> | null = null;
  let ocrAttempted = false;
  let ocrSucceeded = false;
  let ocrError = "";
  if (shouldRunOcr) {
    ocrAttempted = true;
    if (process.env.NODE_ENV !== "production") {
      debugLog("[inventory][receipt-intake][postprocess]", {
        stage: "optional_postprocess_started",
        mode: "ocr"
      });
    }
    try {
      extraction = await extractRawText({
        fileBuffer,
        mimeType,
        enhancedFileBuffer: preprocessedImages?.qrEnhanced?.buffer || null,
        timeoutMs: OCR_ENRICHMENT_TIMEOUT_MS
      });
      if (extraction.warning) {
        ocrError = extraction.warning;
        if (process.env.NODE_ENV !== "production") {
          debugLog("[inventory][receipt-intake][postprocess]", {
            stage: "enrichment_warning",
            mode: "ocr",
            reason: extraction.warning
          });
        }
      } else if (extraction.text.trim().length > 0) {
        ocrSucceeded = true;
      }
    } catch (error) {
      const reason = normalizeOcrEnrichmentError(error);
      ocrError = reason;
      if (process.env.NODE_ENV !== "production") {
        debugLog("[inventory][receipt-intake][postprocess]", {
          stage: "enrichment_warning",
          mode: "ocr",
          reason
        });
      }
    }
  }
  if (traParseSucceeded && ocrAttempted && !ocrSucceeded) {
    warnings.push("Core receipt data captured. Some optional details may need review.");
  } else if (ocrError) {
    warnings.push(`Optional enrichment needs review: ${ocrError}`);
  }

  const text = extraction?.text || "";

  if (!text.trim() && !qrResult.detected) {
    warnings.push("Capture quality is low and automatic text extraction returned limited data.");
  } else if (text.trim().length > 0 && text.trim().length < 40) {
    warnings.push("Extracted text is very limited. Please verify all fields carefully before saving.");
  }

  const ocrHeaderResult = text.trim()
    ? extractHeaderFields(text, fileName)
    : buildEmptyHeaderResult(fileName);
  const mergedHeaderResult = mergeHeaderResults({
    qrParsed: qrResult.parsedFields,
    ocrHeader: ocrHeaderResult.header,
    ocrConfidence: ocrHeaderResult.fieldConfidence
  });
  const ocrExtractedFields = text.trim()
    ? listReadableHeaderFields(ocrHeaderResult.header, ocrHeaderResult.fieldConfidence, qrOcrCompletionFields)
    : [];
  const mergedFinalFields = listPresentHeaderFields(mergedHeaderResult.header, qrOcrCompletionFields);
  const ocrFilledFields = missingFieldsBeforeOCR.filter(
    (field) => mergedHeaderResult.fieldSource[field] === "OCR" && hasHeaderFieldValue(mergedHeaderResult.header[field])
  );
  if (process.env.NODE_ENV !== "production") {
    debugLog("[inventory][receipt-intake][merge]", {
      ocrExtractedFields,
      mergedFinalFields
    });
  }
  const shouldSuppressLimitedQrWarnings =
    ocrFilledFields.length > 0 || (traParseSucceeded && ocrAttempted && !ocrSucceeded);
  const qrWarnings = qrResult.warnings.filter((warning) => {
    if (!shouldSuppressLimitedQrWarnings) {
      return true;
    }
    const lower = warning.toLowerCase();
    return !containsAny(lower, [
      "decoded with limited fields",
      "manual review is still required",
      "limited data",
      "ocr enrichment skipped"
    ]);
  });
  warnings.push(...qrWarnings);

  const header = mergedHeaderResult.header;
  const candidates = text.trim()
    ? extractLineCandidates(text)
    : qrResult.parsedLineCandidates.length > 0
      ? qrResult.parsedLineCandidates
      : [];
  if (candidates.length === 0) {
    warnings.push("No line items were detected automatically yet. Please add or confirm lines before saving.");
  }

  const lines = mapLineCandidatesToExtractionLines({ candidates, inventoryItems });

  if (lines.some((line) => line.extractionConfidence === "LOW")) {
    warnings.push("Some fields are low confidence. Review highlighted line items before confirming.");
  }

  const receiptType = detectReceiptType({ text, lines });
  if (receiptType === "UNCLEAR") {
    warnings.push("Receipt type is unclear. You can still save as expense evidence after review.");
  }
  if (lines.length === 0) {
    warnings.push("Line items were not detected automatically yet. Header fields were captured for review.");
  }

  const scanStatus = resolveScanStatus({
    text: text || qrResult.normalizedRawValue || qrResult.rawValue,
    lines,
    fieldConfidence: mergedHeaderResult.fieldConfidence,
    qr: qrResult
  });

  const extractionMethod = resolveExtractionMethod({
    qrDetected: qrResult.detected,
    ocrMethod: extraction?.method ?? "NONE"
  });
  const preprocessingApplied = extraction?.preprocessingApplied || [];
  const rawTextPreview = text.slice(0, 6000);
  const returnedFrom: "qr_tra" | "qr_tra_plus_ocr" = ocrSucceeded ? "qr_tra_plus_ocr" : "qr_tra";
  const partialEnrichment = traParseSucceeded && ocrAttempted && !ocrSucceeded;
  const enrichmentWarning =
    traParseSucceeded && ocrAttempted && !ocrSucceeded
      ? "Core receipt data captured. Some optional details may need review."
      : ocrError
        ? `Optional enrichment needs review: ${ocrError}`
        : "";
  const intakeDebug = {
    qrDecoded: qrResult.decodeStatus === "DECODED",
    traLookupSucceeded,
    traParseSucceeded,
    ocrAttempted,
    ocrSucceeded,
    ocrError,
    enrichmentWarning,
    returnedFrom,
    partialEnrichment
  };
  const scanDiagnostics = buildReceiptScanDiagnostics({
    qrResult,
    intakeDebug,
    scanStatus,
    extractionMethod
  });

  return {
    header,
    fieldConfidence: mergedHeaderResult.fieldConfidence,
    fieldSource: mergedHeaderResult.fieldSource,
    lines,
    warnings: Array.from(new Set(warnings)),
    rawTextPreview,
    extractionMethod,
    scanStatus,
    receiptType,
    preprocessingApplied,
    qr: qrResult,
    intakeDebug,
    scanDiagnostics,
    debug:
      debug && extraction && extraction.debugCandidates.length > 0
        ? {
            ocrCandidates: extraction.debugCandidates
          }
        : undefined
  };
}

export async function extractReceiptDataFromRawPayload({
  rawPayload,
  inventoryItems
}: {
  rawPayload: string;
  inventoryItems: InventoryReferenceItem[];
}): Promise<ReceiptExtractionResult> {
  const qrResult = await extractQrDataFromRawPayload({
    rawPayload,
    decodePass: "camera-live",
    sourceLabel: "camera"
  });
  const warnings = [...qrResult.warnings];
  const verificationLookup = qrResult.stages.verificationLookup;
  const traLookupSucceeded =
    verificationLookup.attempted && verificationLookup.status === "SUCCESS" && verificationLookup.success;
  const traParseSucceeded =
    traLookupSucceeded &&
    (verificationLookup.parsed ||
      verificationLookup.parsedFieldCount > 0 ||
      verificationLookup.parsedLineItemsCount > 0);

  const fallbackHeader = buildEmptyHeaderResult("camera-scan");
  const mergedHeaderResult = mergeHeaderResults({
    qrParsed: qrResult.parsedFields,
    ocrHeader: fallbackHeader.header,
    ocrConfidence: fallbackHeader.fieldConfidence
  });

  const candidates = qrResult.parsedLineCandidates.length > 0 ? qrResult.parsedLineCandidates : [];
  const lines = mapLineCandidatesToExtractionLines({ candidates, inventoryItems });
  if (lines.length === 0) {
    warnings.push("No line items were detected automatically yet. Header fields were captured for review.");
  }
  if (lines.some((line) => line.extractionConfidence === "LOW")) {
    warnings.push("Some fields are low confidence. Review highlighted line items before confirming.");
  }

  const receiptType = detectReceiptType({
    text: qrResult.normalizedRawValue || qrResult.rawValue,
    lines
  });
  if (receiptType === "UNCLEAR") {
    warnings.push("Receipt type is unclear. You can still save as expense evidence after review.");
  }

  const scanStatus = resolveScanStatus({
    text: qrResult.normalizedRawValue || qrResult.rawValue,
    lines,
    fieldConfidence: mergedHeaderResult.fieldConfidence,
    qr: qrResult
  });

  const extractionMethod = resolveExtractionMethod({
    qrDetected: qrResult.detected,
    ocrMethod: "NONE"
  });
  const intakeDebug = {
    qrDecoded: qrResult.decodeStatus === "DECODED",
    traLookupSucceeded,
    traParseSucceeded,
    ocrAttempted: false,
    ocrSucceeded: false,
    ocrError: "",
    enrichmentWarning: "",
    returnedFrom: "qr_tra" as const,
    partialEnrichment: false
  };
  const scanDiagnostics = buildReceiptScanDiagnostics({
    qrResult,
    intakeDebug,
    scanStatus,
    extractionMethod
  });

  return {
    header: mergedHeaderResult.header,
    fieldConfidence: mergedHeaderResult.fieldConfidence,
    fieldSource: mergedHeaderResult.fieldSource,
    lines,
    warnings: Array.from(new Set(warnings)),
    rawTextPreview: qrResult.normalizedRawValue || qrResult.rawValue,
    extractionMethod,
    scanStatus,
    receiptType,
    preprocessingApplied: [],
    qr: qrResult,
    intakeDebug,
    scanDiagnostics
  };
}

/** Block 8 (Scout N1): queued like extractReceiptData. */
export function extractQrDataOnly(input: Parameters<typeof extractQrDataNow>[0]): ReturnType<typeof extractQrDataNow> {
  return runReceiptExtractionExclusively(() => extractQrDataNow(input));
}

async function extractQrDataNow({
  fileBuffer,
  mimeType,
  qrAssistCrop = null,
  preprocessedImages = null
}: {
  fileBuffer: Buffer;
  mimeType: string;
  qrAssistCrop?: ReceiptQrAssistCrop | null;
  preprocessedImages?: ReceiptPreprocessedImageVariants | null;
}) {
  return extractQrDataFromReceipt({
    fileBuffer,
    mimeType,
    qrAssistCrop,
    preprocessedImages,
    mode: "decode-only"
  });
}
