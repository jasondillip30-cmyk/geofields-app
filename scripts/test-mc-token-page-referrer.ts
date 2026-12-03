// Sentinel B2-09: pages whose URL carries a secret token (/reset-password?token=, /invite/<token>, /join/<token>)
// answer Referrer-Policy: no-referrer, so the token is never passed on as a Referer. Other public pages do not
// need it. The reset page also drops the token from the address bar (history.replaceState) once read.
import assert from "node:assert/strict";
import fs from "node:fs";
import { NextRequest } from "next/server";

import { middleware } from "../src/middleware";

async function policy(path: string) {
  const res = await middleware(new NextRequest("http://localhost" + path));
  return res.headers.get("referrer-policy");
}

async function main() {
  for (const path of ["/reset-password?token=" + "a".repeat(43), "/reset-password", "/invite/" + "b".repeat(43), "/join/" + "c".repeat(43)]) {
    assert.equal(await policy(path), "no-referrer", path);
  }
  for (const path of ["/login", "/signup", "/forgot-password", "/invite", "/joined"]) {
    assert.notEqual(await policy(path), "no-referrer", path);
  }
  const page = fs.readFileSync("src/app/reset-password/page.tsx", "utf8");
  assert.match(page, /window\.history\.replaceState\(null, "", window\.location\.pathname\)/, "reset page strips the token from the URL");
  assert.match(page, /useState\(\(\) => searchParams\.get\("token"\)/, "token read once before it is stripped");
  console.log("token page referrer test passed: no-referrer on reset, invite and join token pages; reset strips the token");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
