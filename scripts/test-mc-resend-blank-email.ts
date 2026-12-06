// Frankie should-fix (launch-integrated, on ced94b7): an unauthenticated verify-email/resend with a blank or missing
// email must not queue deferred work. The signed-in path is deferred only when a session cookie is present (the
// session is still validated after the response). The 202 stays byte-identical. Local disposable Postgres only
// (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { heldAfterResponseCountForTests, holdAfterResponseForTests, settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  process.exitCode = 1;
  assertMcTestDatabaseUrl();
  holdAfterResponseForTests(true);
  try {
    let ip = 0;
    const call = async (body: unknown, cookie?: string) => {
      const res = await resend(new Request("http://localhost/api/auth/verify-email/resend", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${++ip % 250}`,
          ...(cookie ? { cookie } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      }));
      return { status: res.status, body: await res.text() };
    };

    const unauthenticated = [
      ["missing body", undefined],
      ["empty object", {}],
      ["blank email", { email: "" }],
      ["whitespace-only email", { email: "   " }],
      ["null email", { email: null }]
    ] as const;

    const first = await call(unauthenticated[0][1]);
    assert.equal(first.status, 202, "missing body: 202");
    assert.equal(heldAfterResponseCountForTests(), 0, "missing body: queued 0 tasks");
    for (const [label, body] of unauthenticated.slice(1)) {
      const r = await call(body);
      assert.deepEqual(r, first, `${label}: same 202 as missing body`);
      assert.equal(heldAfterResponseCountForTests(), 0, `${label}: queued 0 tasks`);
    }

    const signedIn = await call({ email: "" }, "gf_session=not-validated-here");
    assert.deepEqual(signedIn, first, "cookie + blank email: same 202");
    assert.equal(heldAfterResponseCountForTests(), 1, "cookie + blank email: queued the signed-in path");

    const route = readFileSync("src/app/api/auth/verify-email/resend/route.ts", "utf8");
    const handle = route.slice(route.indexOf("async function handlePOST"));
    assert.match(handle, /session cookie|SESSION_COOKIE|gf_session/, "the signed-in path is gated on a session cookie");
    assert.doesNotMatch(
      handle.split("if (email)")[1] ?? handle,
      /else \{\s*runAfterResponse/,
      "a blank email without a cookie must not fall through to runAfterResponse"
    );

    process.exitCode = 0;
    process.stdout.write("resend blank email: unauthenticated blank, missing or whitespace-only email queues 0 tasks and returns one 202; a session cookie with a blank email still queues the signed-in path.\n");
  } finally {
    holdAfterResponseForTests(false);
    await settleAfterResponseForTests();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
