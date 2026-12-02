import { containsAny, normalizeWhitespace } from "@/lib/inventory-receipt-intake-parse-utils";

export function isLikelyTraLoadingShellText(text: string) {
  const normalized = normalizeWhitespace(decodeHtmlEntities(text)).toLowerCase();
  if (!normalized) {
    return true;
  }
  const loadingPhrases = [
    "page is loading",
    "please wait",
    "processing request",
    "javascript is required",
    "verification portal",
    "loading..."
  ];
  const hasLoadingPhrase = loadingPhrases.some((phrase) => normalized.includes(phrase));
  const strongReceiptSignals = [
    "start of legal receipt",
    "end of legal receipt",
    "purchased items",
    "receipt no",
    "verification code",
    "total incl",
    "total excl",
    "tin",
    "vrn"
  ];
  const strongSignalHits = strongReceiptSignals.filter((signal) => normalized.includes(signal)).length;
  if (hasLoadingPhrase && strongSignalHits < 2) {
    return true;
  }
  if (normalized.length < 220 && hasLoadingPhrase) {
    return true;
  }
  if (normalized.includes("receipt verification portal") && strongSignalHits === 0) {
    return true;
  }
  return false;
}

export function extractTraScriptTextCandidates(html: string) {
  const results: Array<{ source: string; text: string }> = [];
  const scriptMatches = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)).slice(0, 50);
  for (const [index, match] of scriptMatches.entries()) {
    const scriptBody = decodeHtmlEntities(match[1] || "");
    if (!scriptBody) {
      continue;
    }
    const lower = scriptBody.toLowerCase();
    if (!containsAny(lower, ["receipt", "tin", "vrn", "verification", "purchased", "legal"])) {
      continue;
    }
    const directText = normalizeWhitespace(scriptBody.replace(/<[^>]+>/g, " "));
    if (directText.length >= 40) {
      results.push({
        source: `script-body-${index + 1}`,
        text: directText
      });
    }

    const stringLiteralRegex = /(["'])(?:(?=(\\?))\2.)*?\1/g;
    const literals = scriptBody.match(stringLiteralRegex) || [];
    for (const literal of literals.slice(0, 80)) {
      const unescaped = safelyUnescapeJsString(literal);
      if (!unescaped || unescaped.length < 40) {
        continue;
      }
      const lowered = unescaped.toLowerCase();
      if (!containsAny(lowered, ["receipt", "tin", "vrn", "verification", "purchased", "subtotal", "total"])) {
        continue;
      }
      results.push({
        source: `script-literal-${index + 1}`,
        text: normalizeWhitespace(unescaped.replace(/<[^>]+>/g, " "))
      });
    }
  }
  return results.slice(0, 60);
}

function safelyUnescapeJsString(value: string) {
  if (!value || value.length < 2) {
    return "";
  }
  const quote = value[0];
  if ((quote !== "\"" && quote !== "'") || value[value.length - 1] !== quote) {
    return "";
  }
  const inner = value.slice(1, -1);
  if (!inner) {
    return "";
  }
  try {
    const normalized = quote === "'" ? `"${inner.replace(/"/g, "\\\"")}"` : value;
    const parsed = JSON.parse(normalized);
    return typeof parsed === "string" ? parsed : "";
  } catch {
    const fallback = inner
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, " ")
      .replace(/\\t/g, " ")
      .replace(/\\u003c/gi, "<")
      .replace(/\\u003e/gi, ">")
      .replace(/\\\//g, "/")
      .replace(/\\"/g, "\"")
      .replace(/\\'/g, "'");
    return decodeHtmlEntities(fallback);
  }
}

export function decodeHtmlEntities(value: string) {
  if (!value) {
    return "";
  }
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}
