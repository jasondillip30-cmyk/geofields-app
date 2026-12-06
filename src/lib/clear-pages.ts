// Redesign A rework: pages rebuilt to the approved mockups (team redesign/round1/after). They draw their own mockup header
// (title, sub, controls), so the shell's generic top bar is not shown on them.
export const CLEAR_PAGE_PATHS = ["/projects", "/plod", "/approvals", "/spending/profit"] as const;

/** Scout F-RA8: one project's overview (/projects/<id>) also draws its own header; /projects/setup keeps the generic shell. */
const PROJECT_OVERVIEW = /^\/projects\/(?!setup$)[^/]+$/;

export function isClearPage(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.replace(/\/+$/, "") || "/";
  return (CLEAR_PAGE_PATHS as readonly string[]).includes(path) || PROJECT_OVERVIEW.test(path);
}
