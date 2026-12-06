// Scout F-RA9 / F-RA10 (qa/redesign-a-ff390f4.md): the two plod rules shared by the drilling-report routes and the plod form.
// Pure and client-safe; the duplicate lookup lives in plod-guards-server.ts.

/** F-RA10: one plod per date + shift + hole. */
export const DUPLICATE_PLOD_MESSAGE = "Already logged for this shift. Open it to edit.";
/** F-RA9: a plod needs metres or hours. */
export const EMPTY_PLOD_MESSAGE = "Nothing to submit yet. Enter the metres drilled or the hours for this shift.";

const amount = (value: unknown) => {
  const n = typeof value === "number" ? value : Number(typeof value === "string" && value.trim() ? value : 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** The F-RA9 message when metres and every hours field (work, standby, delay) are 0 or blank; otherwise null. */
export function emptyPlodMessage(values: { metres: unknown; workHours: unknown; standbyHours: unknown; delayHours: unknown }): string | null {
  const total = amount(values.metres) + amount(values.workHours) + amount(values.standbyHours) + amount(values.delayHours);
  return total > 0 ? null : EMPTY_PLOD_MESSAGE;
}

/** Hole numbers compare without case or surrounding spaces ("RA-H1" == " ra-h1 "). */
export const normalizePlodHole = (hole: string) => hole.trim().toLowerCase();
