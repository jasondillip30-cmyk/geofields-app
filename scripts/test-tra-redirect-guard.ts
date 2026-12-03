// Security-checklist audit Batch C #3 (SSRF, GF-1 L5): the TRA lookup fetch does not follow redirects on its own;
// every hop is re-checked and must stay on *.tra.go.tz (http/https, no credentials), at most 3 hops. Fake fetch only,
// no network and no database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fetchWithinTra, traRedirectTarget } from "../src/lib/inventory-receipt-intake-qr-pipeline";

const START = "https://verify.tra.go.tz/Verify/ABC123_120000";

function fakeFetch(hops: Record<string, { status: number; location?: string }>, seen: Array<{ url: string; redirect?: RequestRedirect }>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, redirect: init?.redirect });
    const hop = hops[url];
    if (!hop) throw new Error(`unexpected fetch ${url}`);
    return new Response(hop.status >= 300 && hop.status < 400 ? null : "<html>RECEIPT TIN</html>", { status: hop.status, headers: hop.location ? { location: hop.location } : {} });
  }) as typeof fetch;
}

async function main() {
  assert.equal(traRedirectTarget(START, "/Verify/next"), "https://verify.tra.go.tz/Verify/next");
  assert.equal(traRedirectTarget(START, "https://tra.go.tz/x"), "https://tra.go.tz/x");
  for (const bad of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:5432/", "https://evil.example/", "https://tra.go.tz.evil.example/",
    "https://evil.example/?h=tra.go.tz", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@verify.tra.go.tz/", "//evil.example/x", null, ""]) {
    assert.equal(traRedirectTarget(START, bad), null, String(bad));
  }

  const signal = new AbortController().signal;
  // A redirect within TRA is followed (manually), then the page is returned.
  let seen: Array<{ url: string; redirect?: RequestRedirect }> = [];
  const ok = await fetchWithinTra(START, signal, fakeFetch({ [START]: { status: 302, location: "/Verify/page" }, "https://verify.tra.go.tz/Verify/page": { status: 200 } }, seen));
  assert.equal(ok.status, 200);
  assert.deepEqual(seen.map((s) => s.redirect), ["manual", "manual"], "never redirect: follow");

  // A redirect off TRA (cloud metadata, localhost, another site) is refused; the target is never fetched.
  for (const location of ["http://169.254.169.254/latest/meta-data/", "http://localhost:3000/api/x", "https://evil.example/"]) {
    seen = [];
    await assert.rejects(fetchWithinTra(START, signal, fakeFetch({ [START]: { status: 301, location } }, seen)), /redirect away from TRA/);
    assert.deepEqual(seen.map((s) => s.url), [START]);
  }
  // Too many hops.
  const loop: Record<string, { status: number; location?: string }> = {};
  for (let i = 0; i < 6; i++) loop[i === 0 ? START : `https://verify.tra.go.tz/h${i}`] = { status: 302, location: `https://verify.tra.go.tz/h${i + 1}` };
  await assert.rejects(fetchWithinTra(START, signal, fakeFetch(loop, [])), /too many redirects/);
  // A non-TRA start is refused before any request.
  seen = [];
  await assert.rejects(fetchWithinTra("http://127.0.0.1/", signal, fakeFetch({}, seen)), /non-TRA/);
  assert.equal(seen.length, 0);

  // The browser path checks every navigation hop and the final URL.
  const source = readFileSync("src/lib/inventory-receipt-intake-qr-pipeline.ts", "utf8");
  assert.match(source, /route\.fetch\(\{ maxRedirects: 0 \}\)/);
  assert.match(source, /isTraVerificationUrl\(page\.url\(\)\)/);
  assert.doesNotMatch(source, /await fetch\(url,/, "no plain redirect-following fetch left");
  console.log("TRA redirect guard passed: redirects re-checked per hop and must stay on *.tra.go.tz (max 3); off-TRA targets never fetched");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
