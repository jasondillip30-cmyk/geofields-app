// Block 8 (Scout N1): receipt scanning (QR decoding and OCR) is CPU- and memory-heavy, and several at once on one server
// instance stacked up to 4-6 GB. Jobs run one at a time, in order; a failing job does not block the next.
// Wave 1 (Sentinel block 8 should-fix): the queue is bounded. At most RECEIPT_EXTRACTION_MAX_PENDING jobs (one running, the
// rest waiting, each holding its own 4 MB upload) are accepted per instance; the next one is refused at once with
// ReceiptQueueFullError (the route answers 429 and the person tries again). Per instance (a serverless instance serves its own queue).
export const RECEIPT_EXTRACTION_MAX_PENDING = 4;
export const RECEIPT_QUEUE_FULL_MESSAGE = "Receipt scanning is busy. Try again in a few seconds.";

export class ReceiptQueueFullError extends Error {
  constructor() {
    super(RECEIPT_QUEUE_FULL_MESSAGE);
    this.name = "ReceiptQueueFullError";
  }
}

let tail: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** True when the next job would be refused (the route checks this before it reads the upload). */
export function receiptExtractionQueueFull() {
  return waiting >= RECEIPT_EXTRACTION_MAX_PENDING;
}

export function runReceiptExtractionExclusively<T>(job: () => Promise<T>): Promise<T> {
  if (receiptExtractionQueueFull()) return Promise.reject(new ReceiptQueueFullError());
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
