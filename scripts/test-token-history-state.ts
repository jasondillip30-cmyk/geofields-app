// Scout block-4 F7: after a token page strips its address, history.state holds no token either. The Next router
// keeps the address the page was loaded with in its own copy of the entry (seen on /reset-password, which sits
// behind a Suspense boundary, as `"/reset-password#token=<t>"` and `__PAGE__?{"token":"<t>"}`); the strip keeps the
// router's state (marked __NA, which the router passes straight through) with the token cut out, or null when the
// router does not own the entry. No database. Browser-checked against `next start` in the Forge notes (f7/).
import assert from "node:assert/strict";

import { scrubbedHistoryState, takeTokenFromLocation } from "../src/lib/auth/token-links";

const tok = "R".repeat(20) + "e".repeat(23);
function fakeWindow(url: string, state: unknown, stored: string | null = null) {
  const calls: Array<{ state: unknown; url: string }> = [];
  const win = {
    location: new URL(url),
    history: { state, replaceState: (s: unknown, _t: string, next: string) => { calls.push({ state: s, url: next }); win.history.state = s; win.location = new URL(next, win.location.origin); } },
    sessionStorage: { getItem: () => stored, setItem: () => undefined, removeItem: () => undefined }
  };
  (globalThis as unknown as { window: typeof win }).window = win;
  return { win, calls };
}
const routerTree = (page: string, url: string) => ({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["", { children: ["reset-password", { children: [page, {}, url, "refresh"] }] }, null, null, true] });

// Fragment link with the router already owning the entry.
let w = fakeWindow(`https://app.example/reset-password#token=${tok}`, routerTree("__PAGE__", `/reset-password#token=${tok}`));
assert.equal(takeTokenFromLocation("reset"), tok, "the page still gets its token");
assert.equal(w.win.location.href, "https://app.example/reset-password");
assert.equal(w.calls.length, 1);
assert.ok(!JSON.stringify(w.calls[0].state).includes(tok), "no token in history.state");
assert.equal((w.calls[0].state as { __NA?: boolean }).__NA, true, "kept as router state (no router restore, which would copy the tree back)");
assert.deepEqual(w.calls[0].state, routerTree("__PAGE__", "/reset-password#token="), "only the token is cut out; the tree shape stays");

// Legacy ?token= link: the search params are part of the page segment key.
w = fakeWindow(`https://app.example/reset-password?token=${tok}`, routerTree(`__PAGE__?{"token":"${tok}"}`, `/reset-password?token=${tok}`));
assert.equal(takeTokenFromLocation("reset"), tok);
assert.ok(!JSON.stringify(w.win.history.state).includes(tok), "legacy query: no token in history.state");

// Invite / join (router not watching yet): null, as before. Unrelated custom state is not kept.
w = fakeWindow(`https://app.example/invite#token=${tok}`, null);
assert.equal(takeTokenFromLocation("invite"), tok);
assert.equal(w.calls[0].state, null);
w = fakeWindow(`https://app.example/join#token=${tok}`, { other: tok });
takeTokenFromLocation("join");
assert.equal(w.calls[0].state, null, "state the router does not own is dropped");
// Nothing to strip: no replace at all.
w = fakeWindow("https://app.example/reset-password", routerTree("__PAGE__", "/reset-password"));
takeTokenFromLocation("reset");
assert.equal(w.calls.length, 0);
assert.deepEqual(scrubbedHistoryState(null), routerTree("__PAGE__", "/reset-password"));
// Block 7 (Scout F11): signup, verify, then a client navigation back to the bare /invite or /join. The address is clean and the
// token waits in this tab's storage, but the router's copy of the entry still holds the fragment it first saw.
for (const [kind, path] of [["invite", "/invite"], ["join", "/join"]] as const) {
  w = fakeWindow(`https://app.example${path}`, { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["", { children: [kind, { children: ["__PAGE__", {}, `${path}#token=${tok}`, "refresh"] }] }, null, null, true] }, tok);
  assert.equal(takeTokenFromLocation(kind), tok, `${kind}: the page still finds its stored token`);
  assert.equal(w.calls.length, 1, `${kind}: history entry replaced once`);
  assert.equal(w.calls[0].url, path, `${kind}: same bare path`);
  assert.ok(!JSON.stringify(w.win.history.state).includes(tok), `${kind}: no token in history.state after the return`);
  assert.equal((w.win.history.state as { __NA?: boolean }).__NA, true, `${kind}: kept as router state`);
  // Already clean: nothing more to do, no second replace.
  assert.equal(takeTokenFromLocation(kind), tok);
  assert.equal(w.calls.length, 1, `${kind}: clean state is left alone`);
}
// A state the router does not own that holds the token is dropped; unrelated state without it is left alone.
w = fakeWindow("https://app.example/join", { other: tok }, tok);
takeTokenFromLocation("join");
assert.equal(w.calls[0].state, null);
w = fakeWindow("https://app.example/join", { other: "x" }, tok);
takeTokenFromLocation("join");
assert.equal(w.calls.length, 0);
w = fakeWindow("https://app.example/invite", null, tok);
takeTokenFromLocation("invite");
assert.equal(w.calls.length, 0, "no state, nothing to scrub");
delete (globalThis as Record<string, unknown>).window;
console.log("token history state passed: reset (fragment and legacy query), invite and join leave no token in history.state, also when the page is reached again by client navigation after signup and verify (F11)");
