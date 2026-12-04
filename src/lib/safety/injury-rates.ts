// LTIFR / TRIFR (dec4 spec §4). Exact decimal math (BigInt, no floats): rate = injuries x 1,000,000 / hours worked, rounded half-up to 2 places.
// Zero, negative or missing hours is "n/a": never infinity, never 0.
export const RATE_BASE = 1_000_000;
export const NOT_AVAILABLE = "n/a" as const;

/** confirmedImpact values that count (spec §4). UNKNOWN, FIRST_AID, NO_INJURY and unreviewed (null) never count. */
export const LOST_TIME_IMPACTS = ["LOST_TIME", "FATALITY"] as const;
export const RECORDABLE_IMPACTS = ["INJURY", "LOST_TIME", "FATALITY"] as const;

export function injuryCounts(impacts: ReadonlyArray<string | null | undefined>) {
  let lostTime = 0;
  let recordable = 0;
  for (const impact of impacts) {
    if (!impact) continue;
    if ((LOST_TIME_IMPACTS as readonly string[]).includes(impact)) lostTime += 1;
    if ((RECORDABLE_IMPACTS as readonly string[]).includes(impact)) recordable += 1;
  }
  return { lostTime, recordable };
}

/** Parses a plain decimal string ("1234.5"), or a number, into a scaled BigInt. Returns null for anything else (so a bad figure is n/a, not NaN). */
function parseHours(value: string | number | null | undefined): { n: bigint; s: number } | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(6) : "") : String(value).trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const frac = m[2] ?? "";
  return { n: BigInt(m[1] + frac), s: frac.length };
}

/** injuries x 1,000,000 / hours, as a 2-decimal string, or "n/a" when hours are missing or not above zero. */
export function injuryRate(injuries: number, hours: string | number | null | undefined): string {
  const h = parseHours(hours);
  if (!h || h.n <= 0n || !Number.isInteger(injuries) || injuries < 0) return NOT_AVAILABLE;
  // (injuries x 1e6 x 100 x 10^s) / n, half-up
  const num = BigInt(injuries) * BigInt(RATE_BASE) * 100n * 10n ** BigInt(h.s);
  let q = num / h.n;
  if ((num % h.n) * 2n >= h.n) q += 1n;
  const whole = q / 100n;
  const cents = (q % 100n).toString().padStart(2, "0");
  return `${whole}.${cents}`;
}

export function injuryRates(impacts: ReadonlyArray<string | null | undefined>, hours: string | number | null | undefined) {
  const counts = injuryCounts(impacts);
  return { counts, ltifr: injuryRate(counts.lostTime, hours), trifr: injuryRate(counts.recordable, hours) };
}
