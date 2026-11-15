export const BOT_RATES_URL = "https://www.bot.go.tz/ExchangeRate/previous_rates?lang=en";

export interface ReceiptFxQuote {
  source: "BOT" | "MANUAL";
  receiptDate: string;
  rateDate: string;
  tzsPerUsd: number;
  reason?: string;
}

export function isReceiptDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function readReceiptFx(value: unknown, receiptDate: string): ReceiptFxQuote | null {
  if (!value || typeof value !== "object" || !isReceiptDate(receiptDate)) return null;
  const quote = value as Record<string, unknown>;
  const { source, rateDate, tzsPerUsd } = quote;
  if ((source !== "BOT" && source !== "MANUAL") || quote.receiptDate !== receiptDate ||
      !isReceiptDate(rateDate) || rateDate > receiptDate || typeof tzsPerUsd !== "number" ||
      !Number.isFinite(tzsPerUsd) || tzsPerUsd < 1 || tzsPerUsd > 1_000_000) return null;
  const reason = typeof quote.reason === "string" ? quote.reason.trim() : "";
  if (source === "MANUAL" && (reason.length < 5 || reason.length > 300)) return null;
  return { source, receiptDate, rateDate, tzsPerUsd, ...(source === "MANUAL" ? { reason } : {}) };
}

export function convertReceiptAmount(amount: number, quote: ReceiptFxQuote | null, decimals = 2) {
  if (!quote) return amount;
  const value = amount / quote.tzsPerUsd;
  const scale = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

export function suggestReceiptCurrency(header: string, text: string) {
  const code = header.trim().toUpperCase();
  const matches = new Set<string>();
  if (/^[A-Z]{3}$/.test(code)) matches.add(code);
  const upper = text.toUpperCase();
  for (const match of upper.matchAll(/\b(TZS|USD|KES|EUR|GBP|UGX|ZAR|RWF|CAD|AUD|CNY)\b/g)) matches.add(match[1]);
  if (/\b(?:T\.?\s*SHS?\.?|TANZANIAN SHILLINGS?)\b/.test(upper)) matches.add("TZS");
  if (/\bUS\s*\$/.test(upper)) matches.add("USD");
  return matches.size === 1 ? [...matches][0] : "";
}
