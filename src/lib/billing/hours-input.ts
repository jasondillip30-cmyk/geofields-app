// F-SS4 / F-SS6 (Scout 75c73e0): ONE rule for the two hour fields of a drill report (set-up hours and standby hours), used by the API and by the entry form.
//   absent (undefined)          -> `fallback` (an old client or a PATCH that does not send the field keeps / defaults it)
//   blank ("", whitespace, null) -> 0   (blank means "none", the same for both fields, no line and no review)
//   a number or numeric text from 0 to 99999.99 -> that number
//   anything else (negative, NaN, text, Infinity, 100000 or more) -> an error message; never silently 0
// Pure and client-safe (no imports).
export const MAX_REPORT_HOURS = 100000;
export function parseHoursField(raw: unknown, fallback: number, label: string): { value: number; error: string | null } {
  if (raw === undefined) return { value: fallback, error: null };
  if (raw === null || (typeof raw === "string" && raw.trim() === "")) return { value: 0, error: null };
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n) || n < 0 || n >= MAX_REPORT_HOURS) return { value: fallback, error: `${label} must be a number from 0 to 99999.` };
  return { value: n, error: null };
}
