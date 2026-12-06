"use client";

// Redesign A rework: the laptop sidebar exactly as the approved mockups draw it (geofields-team/redesign/round1/after/*-desktop.png;
// clear.css .side/.scope/.grp/.nav): Gevro wordmark, the Scope picker box, grouped links with the mockup icons, an Approvals count badge, and
// a collapsed "More" with the pages the mockup does not draw. Laptop only: phones use the bottom tab bar.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, UserCircle } from "lucide-react";

import { useRole } from "@/components/layout/role-provider";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import { resolveDevRuntimeResetCommand, SESSION_BOOTSTRAP_LOADING_TIMEOUT_MS } from "@/components/layout/session-bootstrap-recovery";
import { Wordmark } from "@/components/brand/brand";
import { ClearIcon } from "@/components/clear/clear-icon";
import { useApprovalsWaitingCount } from "@/components/clear/use-approvals-count";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { clearSidebarNav, isSidebarLinkActive, scopePickerModes, type SidebarLink } from "@/lib/redesign-nav";
import { cn } from "@/lib/utils";
import { WORKSPACE_MODE_LABELS, type WorkspaceMode } from "@/lib/workspace-mode";

export function SessionNavBar({
  sidebarHidden,
  mobileOpen,
  onRequestClose
}: {
  sidebarHidden: boolean;
  mobileOpen: boolean;
  onRequestClose: () => void;
}) {
  const pathname = usePathname();
  const { role, user, loading, bootstrapError, refreshSession, logout, costsVisible } = useRole();
  const { filters, scopeBootstrapped } = useAnalyticsFilters();
  const [hydrated, setHydrated] = useState(false);
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const nav = useMemo(() => clearSidebarNav(role, { costsVisible, mode: filters.workspaceMode }), [costsVisible, filters.workspaceMode, role]);
  const waiting = useApprovalsWaitingCount(role, pathname);

  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (!loading) {
      setLoadingTimedOut(false);
      return;
    }
    const id = window.setTimeout(() => setLoadingTimedOut(true), SESSION_BOOTSTRAP_LOADING_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [loading]);
  useEffect(() => {
    if (nav.more.some((item) => isSidebarLinkActive(item, pathname))) setMoreOpen(true);
  }, [nav.more, pathname]);

  const recoveryMessage = bootstrapError || (loadingTimedOut ? "Access profile is taking longer than expected." : null);
  const bootstrapping = !hydrated || loading || !scopeBootstrapped;
  const close = () => {
    if (mobileOpen) onRequestClose();
  };

  return (
    <aside
      data-testid="clear-sidebar"
      className={cn(
        "hidden shrink-0 flex-col gap-1.5 border-r border-clear-hairline bg-[#fafafc] px-3.5 py-[22px] lg:sticky lg:top-0 lg:flex lg:h-full lg:w-[248px] lg:overflow-y-auto",
        sidebarHidden && "lg:hidden"
      )}
    >
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="mx-2.5 mb-3.5 self-start rounded-md min-h-0" aria-label="Account menu">
            <Wordmark width={68} className="block h-[26px] w-auto" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <div className="px-2 py-1.5 text-sm">
            <p className="font-medium text-ink-900">{user?.name || "Account"}</p>
            <p className="truncate text-xs text-slate-500">{user?.email || ""}</p>
          </div>
          <DropdownMenuItem asChild>
            <Link href="/settings/profile" onClick={close} className="flex items-center gap-2">
              <UserCircle className="h-4 w-4" /> Profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="flex items-center gap-2"
            onSelect={(event) => {
              event.preventDefault();
              void logout();
            }}
          >
            <LogOut className="h-4 w-4" /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {!bootstrapping && !recoveryMessage ? <ScopePicker /> : null}

      {bootstrapping && !recoveryMessage ? <p className="px-3 text-sm text-clear-muted">Loading menu...</p> : null}
      {recoveryMessage ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <p className="text-sm font-medium">Menu unavailable</p>
          <p className="mt-1 text-xs">{recoveryMessage}</p>
          <p className="mt-2 text-[11px]">
            If this persists in local dev, run <code>{resolveDevRuntimeResetCommand()}</code> and refresh.
          </p>
          <button type="button" onClick={() => void refreshSession()} className="mt-3 rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold">
            Retry session
          </button>
        </div>
      ) : null}

      {!bootstrapping && !recoveryMessage ? (
        <nav aria-label="Main" className="flex flex-col gap-1.5">
          {nav.groups.map((group) => (
            <div key={group.title ?? "main"} className="flex flex-col gap-1.5">
              {group.title ? <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-[0.05em] text-clear-muted">{group.title}</p> : null}
              {group.items.map((item) => (
                <SideLink key={item.key} item={item} active={isSidebarLinkActive(item, pathname)} badge={item.badge ? waiting : null} onNavigate={close} />
              ))}
            </div>
          ))}
          {nav.more.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setMoreOpen((open) => !open)}
                aria-expanded={moreOpen}
                className="flex min-h-0 items-center gap-3 rounded-[10px] px-3 py-[9px] text-left text-[15.5px] font-medium text-[#3a3a3d] hover:bg-white"
              >
                <ClearIcon name="more" size={20} />
                <span>More</span>
                <ClearIcon name={moreOpen ? "down" : "chev"} size={16} className="ml-auto text-clear-muted" />
              </button>
              {moreOpen
                ? nav.more.map((item) => <SideLink key={item.key} item={item} active={isSidebarLinkActive(item, pathname)} badge={null} onNavigate={close} small />)
                : null}
            </div>
          ) : null}
        </nav>
      ) : null}
    </aside>
  );
}

function SideLink({ item, active, badge, onNavigate, small }: { item: SidebarLink; active: boolean; badge: number | null; onNavigate: () => void; small?: boolean }) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-[10px] px-3 py-[9px] font-medium transition-colors",
        small ? "pl-5 text-[14.5px]" : "text-[15.5px]",
        active ? "bg-[#e8f1fc] text-[#0071e3]" : "text-[#3a3a3d] hover:bg-white"
      )}
    >
      <ClearIcon name={item.icon} size={20} />
      <span>{item.label}</span>
      {badge && badge > 0 ? (
        <span className="ml-auto rounded-full bg-[#ff3b30] px-[7px] text-xs font-semibold text-white" aria-label={`${badge} waiting`}>
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </Link>
  );
}

/**
 * The workspace Scope picker at the top of the laptop sidebar (mockup .scope box: "Scope / All projects" with a chevron). Scope decides which
 * pages and which project are in play (src/lib/workspace-mode.ts; URL ?workspace= plus sessionStorage, owned by the analytics-filters provider).
 * It is not the Simple / Detailed view, which is density and sits in the page header.
 */
function ScopePicker() {
  const { role } = useRole();
  const { filters, setWorkspaceMode } = useAnalyticsFilters();
  const modes = scopePickerModes(role);
  if (modes.length === 0) return null;
  return (
    <label data-testid="scope-picker" className="relative mx-0.5 mb-3.5 flex items-center justify-between rounded-xl border border-clear-hairline bg-white px-3 py-2 text-sm font-medium">
      <span>
        <small className="block text-xs font-normal text-clear-muted">Scope</small>
        {WORKSPACE_MODE_LABELS[filters.workspaceMode]}
      </span>
      <ClearIcon name="down" size={22} />
      <select
        aria-label="Workspace scope"
        value={filters.workspaceMode}
        onChange={(event) => {
          const mode = event.target.value as WorkspaceMode;
          setWorkspaceMode(mode);
        }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      >
        {modes.map((mode) => (
          <option key={mode} value={mode}>
            {WORKSPACE_MODE_LABELS[mode]}
          </option>
        ))}
      </select>
    </label>
  );
}
