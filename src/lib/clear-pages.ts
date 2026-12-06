// Redesign A rework: pages rebuilt to the approved mockups (geofields-team/redesign/round1/after). They draw their own mockup header
// (title, sub, controls), so the shell's generic top bar is not shown on them.
export const CLEAR_PAGE_PATHS = ["/projects", "/plod", "/approvals", "/spending/profit"] as const;

export function isClearPage(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return (CLEAR_PAGE_PATHS as readonly string[]).includes(pathname.replace(/\/+$/, "") || "/");
}
