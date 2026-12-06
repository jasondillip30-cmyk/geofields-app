// Redesign A slice 1 section 7: the plod form's hours steppers (work, delay, standby). Pure so the rules are tested without a browser.
// A stepper moves a text field's value (the form keeps hours as strings) by +/- one step, never below 0 and never above a day (24 h), and
// shows at most two decimals. A blank field counts as 0 (the same "blank means 0" rule the billing hours use). Nothing here touches money.
export const HOURS_STEP = 0.5;
export const MAX_HOURS_PER_DAY = 24;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Parse the field text; blank or not a finite number is 0, negatives clamp to 0. */
export function parseHoursText(text: string | null | undefined): number {
  const n = Number(String(text ?? "").trim() === "" ? 0 : text);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The text after pressing + (delta > 0) or - (delta < 0): clamped to 0..24, two decimals at most, "0" instead of "-0" or "". */
export function stepHoursText(text: string | null | undefined, delta: number, step = HOURS_STEP): string {
  const next = round2(Math.min(MAX_HOURS_PER_DAY, Math.max(0, parseHoursText(text) + Math.sign(delta) * step)));
  return String(next);
}

/** Can the - / + button still move? Used to disable it at the ends. */
export const canStepDown = (text: string | null | undefined) => parseHoursText(text) > 0;
export const canStepUp = (text: string | null | undefined) => parseHoursText(text) < MAX_HOURS_PER_DAY;

/** Metres drilled today: - and + move by one metre, never below 0 (no daily cap); a typed decimal keeps its fraction. */
export function stepMetresText(text: string | null | undefined, delta: number): string {
  return String(round2(Math.max(0, parseHoursText(text) + Math.sign(delta))));
}
