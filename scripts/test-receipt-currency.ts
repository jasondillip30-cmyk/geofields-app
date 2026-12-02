import assert from "node:assert/strict";
import { buildManualAssistReview, buildReviewStateFromPayload } from "@/components/inventory/receipt-intake-review-state";
import { evaluateSaveReadiness } from "@/components/inventory/receipt-intake-save-readiness";
import { lookupBotUsdQuote, parseBotUsdQuote } from "@/lib/receipt-bot-rates";
import { convertReceiptAmount, readReceiptFx, suggestReceiptCurrency } from "@/lib/receipt-currency";
import { parseReceiptSubmissionPayload } from "@/lib/receipt-intake-submission";

const receiptDate = "2026-10-04";
const table = `<table><tr><th>Currency</th><th>Mean</th><th>Transaction Date</th></tr>
  <tr><td>Dollar</td><td>USD</td><td>2490</td><td>2510</td><td>2,500</td><td>02-Oct-26</td></tr>
  <tr><td>Dollar</td><td>USD</td><td>2990</td><td>3010</td><td>3,000</td><td>05-Oct-26</td></tr>
  <tr><td>Euro</td><td>EUR</td><td>3500</td><td>3510</td><td>3505</td><td>04-Oct-26</td></tr></table>`;
const quote = parseBotUsdQuote(table, receiptDate);
assert.deepEqual(quote, { source: "BOT", receiptDate, rateDate: "2026-10-02", tzsPerUsd: 2500 });
assert.equal(parseBotUsdQuote(table, "2026-10-14"), null);
assert.equal(convertReceiptAmount(250000, quote), 100);
assert.equal(convertReceiptAmount(250000, null), 250000);
assert.equal(readReceiptFx({ ...quote, source: "MANUAL" }, receiptDate), null);
assert.equal(readReceiptFx(quote, "2026-10-05"), null);
assert.equal(readReceiptFx({ ...quote, rateDate: "2026-10-05" }, receiptDate), null);
assert.equal(suggestReceiptCurrency("", "Total 25,000 TSh"), "TZS");
assert.equal(suggestReceiptCurrency("", "Total 25,000"), "");
assert.equal(suggestReceiptCurrency("USD", "Total TZS 25,000"), "");
assert.equal(suggestReceiptCurrency("KES", ""), "KES");

const options = {
  receiptFileName: "",
  defaultClientId: "",
  defaultRigId: "",
  receiptClassification: "EXPENSE_ONLY" as const,
  receiptWorkflowChoice: "PROJECT_PURCHASE" as const,
  initialRequisition: null
};
const scanned = buildReviewStateFromPayload({
  ...options, payload: { extracted: { header: { currency: "TZS", total: 250000 }, rawTextPreview: "Total TZS 250,000" } }
});
assert.equal(scanned.currency, "TZS");
assert.equal(scanned.total, "250000");
assert.ok(evaluateSaveReadiness({ ...scanned, receiptDate }, true).reasons.some((reason) => reason.includes("rate")));
const manual = buildManualAssistReview({ ...options, payload: {}, warning: "", fallbackMode: "MANUAL_ENTRY", items: [] });
assert.equal(manual.currency, "");
assert.ok(evaluateSaveReadiness(manual).reasons.some((reason) => reason.includes("currency")));

for (const fx of [null, quote]) {
  const pending = parseReceiptSubmissionPayload(JSON.stringify({
    status: "SUBMITTED", draft: { receipt: { currency: "TZS", total: 250000, receiptDate, fx }, linkContext: {} }
  }));
  assert.equal(pending?.normalizedDraft?.receipt.total, 250000);
  assert.equal(pending?.normalizedDraft?.receipt.usdTotal, fx ? 100 : null);
}

async function main() {
  const urls: string[] = [];
  const mocked = (async (url, options) => {
    urls.push(String(url));
    if (urls.length === 1) return new Response(
      '<form action="/ExchangeRate/previous_rates"><input name="__RequestVerificationToken" value="synthetic-token" /></form>',
      { headers: { "Set-Cookie": "session=test; HttpOnly" } }
    );
    assert.equal(options?.method, "POST");
    assert.equal(new Headers(options?.headers).get("cookie"), "session=test");
    assert.equal(String(options?.body), "__RequestVerificationToken=synthetic-token&dateFrom=09%2F27%2F2026&dateTo=10%2F04%2F2026");
    return new Response(table);
  }) satisfies typeof fetch;
  assert.deepEqual(await lookupBotUsdQuote(receiptDate, mocked), quote);
  console.log("Receipt currency, review, and historical rate regressions passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
