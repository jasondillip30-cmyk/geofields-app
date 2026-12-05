// Redesign A slice 1, section 8: the Simple / Detailed view switch. Density, not scope: the same route, permissions and data, only how much
// a page shows (workspace modes stay as they are, src/lib/workspace-mode.ts). Pure and client-safe so the rules are tested without a browser.
//  - Phones (under 1024px) are ALWAYS Simple: no switch, a stored value is ignored there.
//  - From 1024px: the person's stored choice, else the role default. Admin and Office default to Detailed; every other role (Manager, Field,
//    and the unnamed Mechanic and Staff, working rule Jason may override) defaults to Simple.
//  - One preference for the whole app, per user, kept in localStorage only (no database column; it does not follow the person across devices).
//  - Detailed never widens access: money still goes through canSeeCosts / pageMoneyVisible on the server (see detailedMoneyVisible).
import { pageMoneyVisible } from "@/lib/cost-visibility-pages";

export type ViewDensity = "simple" | "detailed";
export const VIEW_DENSITIES: readonly ViewDensity[] = ["simple", "detailed"];
/** The switch (and Detailed) exist from this viewport width. Matches Tailwind `lg`. */
export const DENSITY_MIN_WIDTH_PX = 1024;
export const DENSITY_MEDIA_QUERY = `(min-width: ${DENSITY_MIN_WIDTH_PX}px)`;
export const VIEW_DENSITY_KEY_PREFIX = "gevro.view.";

const DETAILED_BY_DEFAULT: ReadonlySet<string> = new Set(["ADMIN", "OFFICE"]);

export const isViewDensity = (value: unknown): value is ViewDensity => value === "simple" || value === "detailed";

/** Role default: Admin and Office Detailed, everybody else (including an unknown or missing role) Simple. */
export function defaultDensityForRole(role: string | null | undefined): ViewDensity {
  return role && DETAILED_BY_DEFAULT.has(role) ? "detailed" : "simple";
}

/** `gevro.view.<userId>`; null when there is no user (nothing is stored for an anonymous visitor). */
export function viewDensityStorageKey(userId: string | null | undefined): string | null {
  return userId ? `${VIEW_DENSITY_KEY_PREFIX}${userId}` : null;
}

/** A stored value that is not exactly "simple" or "detailed" counts as no value. */
export function parseStoredDensity(raw: unknown): ViewDensity | null {
  return isViewDensity(raw) ? raw : null;
}

export type DensityStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readStoredDensity(storage: DensityStorage | null | undefined, userId: string | null | undefined): ViewDensity | null {
  const key = viewDensityStorageKey(userId);
  if (!storage || !key) return null;
  try {
    return parseStoredDensity(storage.getItem(key));
  } catch {
    return null; // storage can be disabled or full
  }
}

/** Returns false when nothing was saved (no user, or storage unavailable). `null` clears the override (back to the role default). */
export function writeStoredDensity(storage: DensityStorage | null | undefined, userId: string | null | undefined, density: ViewDensity | null): boolean {
  const key = viewDensityStorageKey(userId);
  if (!storage || !key) return false;
  try {
    if (density === null) storage.removeItem(key);
    else storage.setItem(key, density);
    return true;
  } catch {
    return false;
  }
}

/** The density a page renders. `isWide` = viewport at least 1024px. A phone is Simple whatever is stored. */
export function resolveViewDensity(input: { role: string | null | undefined; stored: ViewDensity | null; isWide: boolean }): ViewDensity {
  if (!input.isWide) return "simple";
  return input.stored ?? defaultDensityForRole(input.role);
}

/** The header switch is shown from 1024px for a signed-in user only. */
export const canShowDensitySwitch = (input: { isWide: boolean; hasUser: boolean }) => input.isWide && input.hasUser;

/**
 * Detailed money (charts, rates, margins, amounts) shows only when the server-computed `costsVisible` allows finance:view. Costs OFF for the
 * viewer means no money in Simple AND Detailed. `costsVisible` is the canSeeCosts value the session carries.
 */
export function detailedMoneyVisible(role: string | null | undefined, density: ViewDensity, costsVisible: boolean | null | undefined): boolean {
  return density === "detailed" && pageMoneyVisible(role, costsVisible === true);
}

/** Simple and Detailed both show money only to a viewer who may see costs; this is the single yes/no every Redesign A page uses. */
export const densityMoneyVisible = (role: string | null | undefined, costsVisible: boolean | null | undefined) =>
  pageMoneyVisible(role, costsVisible === true);
