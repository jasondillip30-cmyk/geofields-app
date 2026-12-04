// Hours-worked sources for LTIFR / TRIFR (dec4 spec §4). MANUAL is built. TIMESHEET and CREW_HOURS are HOOKS ONLY: an interface and a source
// list so the later build plugs in without a schema change; no provider is registered and nothing is pulled. Spec for the later build: per
// person-day use timesheet hours when a timesheet exists, otherwise crew hours (ProjectLaborEntry.hoursWorked), never both for one person-day.
export const HOURS_SOURCES = ["MANUAL", "TIMESHEET", "CREW_HOURS"] as const;
export type HoursSource = (typeof HOURS_SOURCES)[number];
export type AutoHoursSource = Exclude<HoursSource, "MANUAL">;

export type HoursScope = { periodStart: string; periodEnd: string; projectId: string | null };

/** A later automatic source. `total` returns the hours as a decimal string, or null when the source has nothing for the scope. */
export interface AutoHoursProvider {
  readonly source: AutoHoursSource;
  total(scope: HoursScope): Promise<string | null>;
}

/** Registered automatic providers. Empty on purpose: nothing is pulled until a later build registers one. */
export const AUTO_HOURS_PROVIDERS: readonly AutoHoursProvider[] = [];

export type ResolvedHours =
  | { source: HoursSource; hours: string }
  | { source: null; hours: null };

/** Manual wins when saved for the period; otherwise the first automatic provider with a figure; otherwise none ("hours needed"). */
export async function resolveHours(scope: HoursScope, manual: string | null, providers: readonly AutoHoursProvider[] = AUTO_HOURS_PROVIDERS): Promise<{ used: ResolvedHours; manual: string | null; auto: Array<{ source: AutoHoursSource; hours: string | null }> }> {
  const auto: Array<{ source: AutoHoursSource; hours: string | null }> = [];
  for (const provider of providers) auto.push({ source: provider.source, hours: await provider.total(scope) });
  if (manual !== null) return { used: { source: "MANUAL", hours: manual }, manual, auto };
  const found = auto.find((a) => a.hours !== null);
  return { used: found ? { source: found.source, hours: found.hours! } : { source: null, hours: null }, manual, auto };
}
