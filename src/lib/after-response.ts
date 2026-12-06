// Work that must not change the response: run it after the response is sent (Sentinel B2-03). Inside a Next
// request it goes through `after()` from next/server (Vercel keeps the function alive for it, waitUntil-style);
// outside one (scripts, tests) it runs un-awaited. Either way errors are caught and logged by label and error class
// only, never the message (mail errors can echo the link or address).
import { after } from "next/server";

const pending = new Set<Promise<void>>();
const held: Array<() => void> = [];
let holdForTests = false;

/** Tests only: queue after-response work and start it in settleAfterResponseForTests, so the test can observe the response before any write. */
export function holdAfterResponseForTests(hold = true) {
  holdForTests = hold;
  if (!hold) held.length = 0;
}

/** Tests only: how many after-response tasks are queued and not yet started. */
export function heldAfterResponseCountForTests(): number {
  return held.length;
}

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
    const start = () => {
      const run = guarded().finally(() => pending.delete(run));
      pending.add(run);
    };
    if (holdForTests) held.push(start);
    else start();
  }
}

/** Tests only: start any held work, then wait for un-awaited after-response work started outside a Next request. */
export async function settleAfterResponseForTests() {
  const starts = held.splice(0);
  for (const start of starts) start();
  while (pending.size > 0) await Promise.all([...pending]);
}
