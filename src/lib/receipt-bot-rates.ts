import { BOT_RATES_URL, isReceiptDate, type ReceiptFxQuote } from "@/lib/receipt-currency";

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const quoteCache = new Map<string, { quote: ReceiptFxQuote; expires: number }>();

function lookback(date: string) {
  const start = new Date(date + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - 7);
  return start.toISOString().slice(0, 10);
}

export function parseBotUsdQuote(html: string, receiptDate: string): ReceiptFxQuote | null {
  if (!isReceiptDate(receiptDate)) return null;
  const first = lookback(receiptDate);
  const quotes = new Map<string, number>();
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (!/<th\b[^>]*>\s*Mean\s*<\/th>/i.test(table[1]) ||
        !/<th\b[^>]*>\s*Transaction Date\s*<\/th>/i.test(table[1])) continue;
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>\s*([^<]*?)\s*<\/td>/gi)].map((cell) => cell[1].trim());
      if (cells.length !== 6 || cells[1] !== "USD") continue;
      const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{2})$/.exec(cells[5]);
      const month = match ? months.indexOf(match[2]) + 1 : 0;
      if (!match || !month) continue;
      const rateDate = `20${match[3]}-${String(month).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
      const rate = Number(cells[4].replace(/,/g, ""));
      if (!isReceiptDate(rateDate) || rateDate < first || rateDate > receiptDate || !Number.isFinite(rate) || rate < 1 || rate > 1_000_000) continue;
      if (quotes.has(rateDate) && quotes.get(rateDate) !== rate) return null;
      quotes.set(rateDate, rate);
    }
  }
  const rateDate = [...quotes.keys()].sort().pop();
  return rateDate ? { source: "BOT", receiptDate, rateDate, tzsPerUsd: quotes.get(rateDate)! } : null;
}

export async function lookupBotUsdQuote(receiptDate: string, fetchRate = fetch): Promise<ReceiptFxQuote | null> {
  if (!isReceiptDate(receiptDate)) return null;
  const cached = fetchRate === fetch ? quoteCache.get(receiptDate) : undefined;
  if (cached && cached.expires > Date.now()) return cached.quote;
  const options = { signal: AbortSignal.timeout(7000), cache: "no-store" as const, redirect: "error" as const };
  const response = await fetchRate(BOT_RATES_URL, options);
  if (!response.ok) return null;
  const page = await response.text();
  const form = page.match(/<form\b[^>]*action="\/ExchangeRate\/previous_rates"[^>]*>([\s\S]*?)<\/form>/i)?.[1];
  const token = form?.match(/name="__RequestVerificationToken"[^>]*value="([A-Za-z0-9_-]+)"/)?.[1];
  const cookies = response.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
  if (!token || !cookies) return null;
  const dateInput = (iso: string) => iso.slice(5, 7) + "/" + iso.slice(8, 10) + "/" + iso.slice(0, 4);
  const rateResponse = await fetchRate(new URL("/ExchangeRate/previous_rates", BOT_RATES_URL), {
    ...options,
    method: "POST",
    headers: { Cookie: cookies, Referer: BOT_RATES_URL },
    body: new URLSearchParams({
      __RequestVerificationToken: token,
      dateFrom: dateInput(lookback(receiptDate)),
      dateTo: dateInput(receiptDate)
    })
  });
  const quote = rateResponse.ok ? parseBotUsdQuote(await rateResponse.text(), receiptDate) : null;
  if (quote && fetchRate === fetch) {
    if (quoteCache.size >= 100) quoteCache.clear();
    quoteCache.set(receiptDate, { quote, expires: Date.now() + 15 * 60_000 });
  }
  return quote;
}
