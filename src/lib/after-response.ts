// Work that must not change the response: run it after the response is sent (Sentinel B2-03). Inside a Next
// request it goes through `after()` from next/server (Vercel keeps the function alive for it, waitUntil-style);
// outside one (scripts, tests) it runs un-awaited. Either way errors are caught and logged by label and error class
// only, never the message (mail errors can echo the link or address).
import { after } from "next/server";

const pending = new Set<Promise<void>>();

export function runAfterResponse(label: string, task: () => Promise<unknown>) {
  const guarded = async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[after-response] ${label} failed (${error instanceof Error ? error.name : typeof error})`);
    }
  };
  try {
    after(guarded);
  } catch {
    const run = guarded().finally(() => pending.delete(run));
    pending.add(run);
  }
}

/** Tests only: wait for un-awaited after-response work started outside a Next request. */
export async function settleAfterResponseForTests() {
  while (pending.size > 0) await Promise.all([...pending]);
}
