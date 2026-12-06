"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Globe2, LogOut, X, UserCircle } from "lucide-react";

import { ClearIcon, type ClearIconName } from "@/components/clear/clear-icon";
import { useApprovalsWaitingCount } from "@/components/clear/use-approvals-count";

import { AccountSwitcherLinks } from "@/components/layout/account-switcher-links";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import { useRole } from "@/components/layout/role-provider";
import { roleLabels } from "@/lib/auth/roles";
import { canUseLaunchGlobe } from "@/lib/auth/workspace-launch-access";
import { isWorkspaceLaunchEnabled } from "@/lib/feature-flags";
import { visibleSidebarNavGroups } from "@/lib/sidebar-nav";
import { hrefForMode, isTabActive, phoneTabsForRole } from "@/lib/redesign-nav";
import { cn } from "@/lib/utils";

// The mockup tab icons (round1 build.py tabbar()).
const TAB_ICONS: Record<string, ClearIconName> = {
  projects: "projects",
  plod: "plod",
  approvals: "approvals",
  money: "profit",
  safety: "safety",
  maintenance: "maintenance",
  workshop: "maintenance",
  inventory: "inventory",
  requests: "list"
};

/**
 * Phone navigation (Redesign A section 3): a bottom tab bar, shown under 1024px only. The last tab is always "More": every other page the
 * role may open (grouped like the laptop sidebar), the Globe view, the profile/account links and Logout.
 */
export function PhoneTabBar({ onOpenGlobe }: { onOpenGlobe?: () => void }) {
  const pathname = usePathname();
  const { role, user, costsVisible, logout } = useRole();
  const { filters } = useAnalyticsFilters();
  const [moreOpen, setMoreOpen] = useState(false);

  const tabs = useMemo(() => phoneTabsForRole(role, { costsVisible }), [role, costsVisible]);
  // More lists every page the role may open, ignoring the workspace mode (each link carries ?workspace= when its route needs another mode).
  const moreGroups = useMemo(() => {
    const seen = new Set(tabs.map((tab) => tab.href.split("?")[0]));
    return (["all-projects", "project", "workshop"] as const)
      .flatMap((mode) => visibleSidebarNavGroups(role, mode))
      .reduce<Array<{ title: string; items: Array<{ href: string; label: string }> }>>((groups, group) => {
        const existing = groups.find((entry) => entry.title === group.title) ?? (groups.push({ title: group.title, items: [] }), groups[groups.length - 1]);
        for (const item of group.items) {
          if (seen.has(item.href) || existing.items.some((entry) => entry.href === item.href)) continue;
          existing.items.push({ href: item.href, label: item.label });
        }
        return groups;
      }, [])
      .filter((group) => group.items.length > 0);
  }, [role, tabs]);
  const waiting = useApprovalsWaitingCount(role, pathname);
  const globeOffered = Boolean(onOpenGlobe) && isWorkspaceLaunchEnabled() && canUseLaunchGlobe(role);

  useEffect(() => setMoreOpen(false), [pathname]);
  useEffect(() => {
    if (!moreOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setMoreOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  if (!user) return null;
  // The plod form's sticky "Submit for approval" bar takes the tab bar's place (mockup plod-phone).
  if (pathname === "/plod") return null;
  const moreActive = moreOpen || (!tabs.some((tab) => isTabActive(tab, pathname)) && pathname !== "/");

  return (
    <>
      <nav
        aria-label="Main"
        data-testid="phone-tab-bar"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[#d2d2d7] bg-white/[.92] px-1.5 pb-[calc(26px+env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl lg:hidden"
      >
        <ul className="mx-auto flex max-w-xl items-stretch justify-around">
          {tabs.map((tab) => {
            const active = isTabActive(tab, pathname);
            return (
              <li key={tab.key} className="flex-1">
                <Link
                  href={hrefForMode(tab.href, filters.workspaceMode)}
                  aria-current={active ? "page" : undefined}
                  className={cn("relative flex min-h-11 min-w-16 flex-col items-center justify-center gap-[3px] text-[11px] font-medium", active ? "text-[#0071e3]" : "text-[#6e6e73]")}
                >
                  {tab.key === "approvals" && waiting ? (
                    <span className="absolute -top-1 right-3 rounded-full bg-[#ff3b30] px-1.5 text-[11px] font-semibold text-white" aria-label={`${waiting} waiting`}>
                      {waiting > 99 ? "99+" : waiting}
                    </span>
                  ) : null}
                  <ClearIcon name={TAB_ICONS[tab.key] ?? "projects"} size={22} />
                  {tab.label}
                </Link>
              </li>
            );
          })}
          <li className="flex-1">
            <button
              type="button"
              onClick={() => setMoreOpen((open) => !open)}
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              className={cn("flex !min-h-11 w-full flex-col items-center justify-center gap-[3px] rounded-none text-[11px] font-medium", moreActive ? "text-[#0071e3]" : "text-[#6e6e73]")}
            >
              <ClearIcon name="more" size={22} />
              More
            </button>
          </li>
        </ul>
      </nav>

      {moreOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="More">
          <button type="button" aria-label="Close more menu" className="absolute inset-0 bg-black/40" onClick={() => setMoreOpen(false)} />
          <section className="absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-[28px] bg-clear-page px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-4 shadow-card">
            <div className="mb-3 flex items-center justify-between">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-clear-text">{user.name}</p>
                <p className="text-sm text-clear-muted">{roleLabels[user.role]}</p>
              </div>
              <button type="button" onClick={() => setMoreOpen(false)} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-full bg-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            {moreGroups.map((group) => (
              <div key={group.title} className="mb-3">
                <p className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-clear-muted">{group.title}</p>
                <ul className="overflow-hidden rounded-card bg-white">
                  {group.items.map((item) => (
                    <li key={item.href} className="border-b border-clear-hairline/60 last:border-b-0">
                      <Link href={hrefForMode(item.href, filters.workspaceMode)} className="flex min-h-[48px] items-center px-4 text-base text-clear-text">
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <ul className="overflow-hidden rounded-card bg-white">
              {globeOffered ? (
                <li className="border-b border-clear-hairline/60">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onOpenGlobe?.();
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 rounded-none px-4 text-left text-base text-clear-text"
                  >
                    <Globe2 className="h-5 w-5" /> Globe view
                  </button>
                </li>
              ) : null}
              <li className="border-b border-clear-hairline/60">
                <Link href="/settings/profile" className="flex min-h-[48px] items-center gap-3 px-4 text-base text-clear-text">
                  <UserCircle className="h-5 w-5" /> Profile
                </Link>
              </li>
              <li className="px-4 py-2">
                <AccountSwitcherLinks userId={user.id} />
              </li>
              <li>
                <button type="button" onClick={() => void logout()} className="flex min-h-[48px] w-full items-center gap-3 rounded-none px-4 text-left text-base font-medium text-[#d70015]">
                  <LogOut className="h-5 w-5" /> Log out
                </button>
              </li>
            </ul>
          </section>
        </div>
      ) : null}
    </>
  );
}
