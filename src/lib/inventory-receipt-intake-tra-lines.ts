import { roundCurrency } from "@/lib/inventory-server";
import {
  cleanupDescription,
  containsAny,
  lineSkipKeywords,
  normalizeName,
  normalizeWhitespace,
  parseNumberSafe
} from "@/lib/inventory-receipt-intake-parse-utils";
import {
  decodeHtmlEntities,
  extractTraScriptTextCandidates,
  isLikelyTraLoadingShellText
} from "@/lib/inventory-receipt-intake-tra-html";
import type { ReceiptLineCandidate } from "@/lib/inventory-receipt-intake";

export function extractTraLineCandidates(html: string, text: string) {
  const targetedHtml = extractTraPurchasedItemsSection(html) || html;
  const lineCandidates: ReceiptLineCandidate[] = [];
  lineCandidates.push(...extractTraTableLineCandidates(targetedHtml));
  lineCandidates.push(...extractTraNonTableLineCandidates(targetedHtml));
  lineCandidates.push(...extractTraScriptLineCandidates(html));
  if (lineCandidates.length > 0) {
    return mergeDuplicateLineCandidates(lineCandidates).slice(0, 40);
  }
  return extractLineCandidates(text).slice(0, 40);
}

function extractTraTableLineCandidates(html: string) {
  const lineCandidates: ReceiptLineCandidate[] = [];
  const rows = Array.from(html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)).map((row) =>
    Array.from((row[1] || "").matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi))
      .map((cell) => normalizeWhitespace(decodeHtmlEntities((cell[1] || "").replace(/<[^>]+>/g, " "))))
      .filter(Boolean)
  );

  for (const row of rows) {
    if (row.length < 2) {
      continue;
    }
    const loweredJoined = row.join(" ").toLowerCase();
    if (
      containsAny(loweredJoined, [
        "subtotal",
        "grand total",
        "vat",
        "tax",
        "total inclusive",
        "total incl",
        "total excl",
        "amount due"
      ])
    ) {
      continue;
    }
    if (containsAny(loweredJoined, ["description", "qty", "quantity", "unit price", "line total", "amount"])) {
      continue;
    }
    const amountTokens = row.flatMap((cell) =>
      (cell.match(/-?\d[\d,]*(?:\.\d+)?/g) || []).map((token) => parseNumberSafe(token))
    );
    const positiveAmounts = amountTokens.filter((value) => Number.isFinite(value) && value > 0);
    if (positiveAmounts.length === 0) {
      continue;
    }

    const descriptionCell =
      row.find((cell) => /[a-z]/i.test(cell) && !/^\d[\d,]*(?:\.\d+)?$/.test(cell)) || row[0] || "";
    const description = cleanupDescription(descriptionCell);
    if (!description || containsAny(description.toLowerCase(), lineSkipKeywords)) {
      continue;
    }

    const qty = positiveAmounts.length >= 2 && positiveAmounts[0] <= 1000 ? positiveAmounts[0] : 1;
    const lineTotal = positiveAmounts[positiveAmounts.length - 1];
    const unitPrice = positiveAmounts.length >= 3 ? positiveAmounts[positiveAmounts.length - 2] : lineTotal / Math.max(1, qty);

    lineCandidates.push({
      description,
      quantity: roundCurrency(Math.max(1, qty)),
      unitPrice: roundCurrency(Math.max(0, unitPrice)),
      lineTotal: roundCurrency(Math.max(0, lineTotal)),
      extractionConfidence: positiveAmounts.length >= 2 ? "HIGH" : "MEDIUM"
    });
  }
  return lineCandidates;
}

function extractTraNonTableLineCandidates(html: string) {
  const lineCandidates: ReceiptLineCandidate[] = [];
  const blocks = Array.from(html.matchAll(/<(?:li|div|p)[^>]*>([\s\S]{1,280}?)<\/(?:li|div|p)>/gi))
    .map((match) => normalizeWhitespace(decodeHtmlEntities((match[1] || "").replace(/<[^>]+>/g, " "))))
    .filter(Boolean)
    .slice(0, 700);
  for (const block of blocks) {
    const lower = block.toLowerCase();
    if (!/[a-z]/i.test(block) || !/\d/.test(block)) {
      continue;
    }
    if (
      isLikelyTraLoadingShellText(lower) ||
      isLikelyLineSummaryText(lower) ||
      containsAny(lower, lineSkipKeywords)
    ) {
      continue;
    }
    const explicit = parseExplicitLinePattern(block);
    if (explicit) {
      lineCandidates.push(explicit);
      continue;
    }
    const fallback = parseFallbackLinePattern(block);
    if (!fallback) {
      continue;
    }
    const hasLineHints = containsAny(lower, ["qty", "quantity", "unit price", "line total", "amount", "item"]);
    if (fallback.extractionConfidence === "LOW" && !hasLineHints) {
      continue;
    }
    lineCandidates.push(fallback);
  }
  return lineCandidates;
}

function extractTraScriptLineCandidates(html: string) {
  const lineCandidates: ReceiptLineCandidate[] = [];
  const scriptCandidates = extractTraScriptTextCandidates(html).slice(0, 40);
  for (const scriptCandidate of scriptCandidates) {
    const scriptText = normalizeWhitespace(scriptCandidate.text);
    if (!scriptText || isLikelyTraLoadingShellText(scriptText)) {
      continue;
    }
    lineCandidates.push(...extractLineCandidates(scriptText));
    const objectMatches = Array.from(scriptText.matchAll(/\{[^{}]{20,500}\}/g)).slice(0, 120);
    for (const objectMatch of objectMatches) {
      const parsed = parseStructuredScriptObjectLine(objectMatch[0] || "");
      if (!parsed) {
        continue;
      }
      lineCandidates.push(parsed);
    }
  }
  return lineCandidates;
}

function parseStructuredScriptObjectLine(raw: string): ReceiptLineCandidate | null {
  if (!raw || raw.length < 20) {
    return null;
  }
  const description = cleanupDescription(
    (raw.match(/(?:description|item(?:name)?|product|goods|name)\s*[:=]\s*["']?([a-z0-9][^,"'}]{1,80})/i)?.[1] || "")
      .replace(/\\"/g, "\"")
      .replace(/\\'/g, "'")
  );
  if (!description) {
    return null;
  }
  const lowerDescription = description.toLowerCase();
  if (isLikelyLineSummaryText(lowerDescription) || containsAny(lowerDescription, lineSkipKeywords)) {
    return null;
  }
  const quantity = parseNumberSafe(raw.match(/(?:qty|quantity)\s*[:=]\s*["']?([0-9][0-9.,]{0,10})/i)?.[1] || "1");
  const unitPrice = parseNumberSafe(raw.match(/(?:unitprice|unit_price|price)\s*[:=]\s*["']?([0-9][0-9.,]{0,12})/i)?.[1] || "0");
  const lineTotalRaw =
    raw.match(/(?:linetotal|line_total|amount|total|value)\s*[:=]\s*["']?([0-9][0-9.,]{0,12})/i)?.[1] || "";
  const lineTotalParsed = parseNumberSafe(lineTotalRaw);
  const safeQuantity = Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
  const safeUnitPrice = Number.isFinite(unitPrice) && unitPrice > 0 ? unitPrice : 0;
  const safeLineTotal =
    Number.isFinite(lineTotalParsed) && lineTotalParsed > 0
      ? lineTotalParsed
      : safeUnitPrice > 0
        ? safeUnitPrice * safeQuantity
        : 0;
  if (safeLineTotal <= 0) {
    return null;
  }
  return {
    description,
    quantity: roundCurrency(Math.max(1, safeQuantity)),
    unitPrice: roundCurrency(Math.max(0, safeUnitPrice || safeLineTotal / Math.max(1, safeQuantity))),
    lineTotal: roundCurrency(safeLineTotal),
    extractionConfidence: safeUnitPrice > 0 ? "MEDIUM" : "LOW"
  };
}

function isLikelyLineSummaryText(loweredText: string) {
  return containsAny(loweredText, [
    "subtotal",
    "grand total",
    "vat",
    "tax",
    "total inclusive",
    "total incl",
    "total excl",
    "amount due",
    "description",
    "unit price",
    "line total",
    "page is loading",
    "please wait",
    "processing request"
  ]);
}

function extractTraPurchasedItemsSection(html: string) {
  const lower = html.toLowerCase();
  const start = lower.indexOf("purchased items");
  if (start < 0) {
    return "";
  }
  const endCandidates = [
    lower.indexOf("subtotal", start + 14),
    lower.indexOf("total excl", start + 14),
    lower.indexOf("total incl", start + 14),
    lower.indexOf("end of legal receipt", start + 14)
  ].filter((entry) => entry >= 0);
  const end = endCandidates.length > 0 ? Math.min(...endCandidates) : Math.min(html.length, start + 32000);
  const from = Math.max(0, start - 1600);
  const to = Math.min(html.length, end + 2600);
  return html.slice(from, to);
}

function extractLineCandidates(text: string): ReceiptLineCandidate[] {
  const lines = text
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter(Boolean);

  const results: ReceiptLineCandidate[] = [];
  for (const rawLine of lines) {
    const line = normalizeWhitespace(rawLine);
    if (!/[a-z]/i.test(line)) {
      continue;
    }
    if (containsAny(line.toLowerCase(), lineSkipKeywords)) {
      continue;
    }

    const explicit = parseExplicitLinePattern(line);
    if (explicit) {
      results.push(explicit);
      continue;
    }

    const fallback = parseFallbackLinePattern(line);
    if (fallback) {
      results.push(fallback);
    }
  }

  if (results.length === 0) {
    return [];
  }

  return mergeDuplicateLineCandidates(results);
}

function parseExplicitLinePattern(line: string): ReceiptLineCandidate | null {
  const match = line.match(
    /^(.*?)[\s\t]+(\d+(?:[.,]\d+)?)\s*(?:x|@)?\s*(\d[\d,]*(?:\.\d+)?)\s+(\d[\d,]*(?:\.\d+)?)$/i
  );
  if (!match) {
    return null;
  }

  const description = cleanupDescription(match[1] || "");
  const quantity = parseNumberSafe(match[2] || "");
  const unitPrice = parseNumberSafe(match[3] || "");
  const lineTotal = parseNumberSafe(match[4] || "");
  if (!description || quantity <= 0 || unitPrice < 0 || lineTotal < 0) {
    return null;
  }

  return {
    description,
    quantity,
    unitPrice: roundCurrency(unitPrice),
    lineTotal: roundCurrency(lineTotal),
    extractionConfidence: "HIGH"
  };
}

function parseFallbackLinePattern(line: string): ReceiptLineCandidate | null {
  const amountMatches = line.match(/-?\d[\d,]*(?:\.\d+)?/g) || [];
  const amounts = amountMatches.map((token) => parseNumberSafe(token)).filter((value) => Number.isFinite(value) && value > 0);
  if (amounts.length === 0) {
    return null;
  }

  const description = cleanupDescription(line.replace(/-?\d[\d,]*(?:\.\d+)?/g, " "));
  if (!description || description.length < 3) {
    return null;
  }

  if (amounts.length >= 2) {
    const qtyCandidate = amounts[0] <= 1000 ? amounts[0] : 1;
    const lineTotal = amounts[amounts.length - 1];
    let unitPrice = amounts.length >= 3 ? amounts[amounts.length - 2] : lineTotal / Math.max(1, qtyCandidate);
    if (Math.abs(unitPrice - lineTotal) < 0.01 && qtyCandidate > 1) {
      unitPrice = lineTotal / qtyCandidate;
    }
    return {
      description,
      quantity: roundCurrency(Math.max(1, qtyCandidate)),
      unitPrice: roundCurrency(Math.max(0, unitPrice)),
      lineTotal: roundCurrency(Math.max(0, lineTotal)),
      extractionConfidence: "MEDIUM"
    };
  }

  return {
    description,
    quantity: 1,
    unitPrice: roundCurrency(amounts[0]),
    lineTotal: roundCurrency(amounts[0]),
    extractionConfidence: "LOW"
  };
}

function mergeDuplicateLineCandidates(lines: ReceiptLineCandidate[]) {
  const byDescription = new Map<string, ReceiptLineCandidate>();
  for (const line of lines) {
    const key = normalizeName(line.description);
    if (!key) {
      continue;
    }
    const existing = byDescription.get(key);
    if (!existing) {
      byDescription.set(key, line);
      continue;
    }
    const mergedQuantity = roundCurrency(existing.quantity + line.quantity);
    const mergedTotal = roundCurrency(existing.lineTotal + line.lineTotal);
    byDescription.set(key, {
      description: existing.description,
      quantity: mergedQuantity,
      unitPrice: mergedQuantity > 0 ? roundCurrency(mergedTotal / mergedQuantity) : existing.unitPrice,
      lineTotal: mergedTotal,
      extractionConfidence:
        existing.extractionConfidence === "LOW" || line.extractionConfidence === "LOW"
          ? "LOW"
          : existing.extractionConfidence === "MEDIUM" || line.extractionConfidence === "MEDIUM"
            ? "MEDIUM"
            : "HIGH"
    });
  }
  return Array.from(byDescription.values()).slice(0, 80);
}
