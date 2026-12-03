// Block 8 (Scout N1): receipt scanning (QR decoding and OCR) is CPU- and memory-heavy, and several at once on one server
// instance stacked up to 4-6 GB. Jobs run one at a time, in order; a failing job does not block the next. No timeouts or
// rejections here: a waiting request just waits its turn (each job is now seconds, and holds only its own 4 MB upload).
// Per instance (a serverless instance serves its own queue).
let tail: Promise<unknown> = Promise.resolve();
let waiting = 0;

export function runReceiptExtractionExclusively<T>(job: () => Promise<T>): Promise<T> {
  waiting += 1;
  const run = tail.then(
    () => job(),
    () => job()
  );
  const settled = run.then(
    () => undefined,
    () => undefined
  );
  tail = settled.then(() => {
    waiting -= 1;
  });
  return run;
}

/** Jobs queued or running (tests, diagnostics). */
export function receiptExtractionBacklog() {
  return waiting;
}
