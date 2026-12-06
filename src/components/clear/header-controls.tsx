"use client";

// The right side of the mockup page header (round1 build.py topbar(): `.top .right`): the Simple | Detailed switch (laptop only, where the page
// has both views), an "All dates" pill (the analytics date range), and the round initials avatar whose menu holds the account actions.
import { useEffect, useRef, useState } from "react";
import { LogOut, PanelLeft, UserCircle } from "lucide-react";
import Link from "next/link";

import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import { formatScopeDate } from "@/components/layout/filter-scope-banner";
import { useRole } from "@/components/layout/role-provider";
import { AccountSwitcherLinks } from "@/components/layout/account-switcher-links";
import { ViewSwitch } from "@/components/layout/view-switch";
import { ClearIcon } from "@/components/clear/clear-icon";
import { useShellActions } from "@/components/clear/shell-actions";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { roleLabels } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";

export function initialsOf(name: string | null | undefined) {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

export function HeaderControls({ dates = true, viewSwitch = true, className }: { dates?: boolean; viewSwitch?: boolean; className?: string }) {
  return (
    <div className={cn("hidden items-center gap-3.5 lg:flex", className)} data-testid="header-controls">
      {viewSwitch ? <ViewSwitch /> : null}
      {dates ? <DatesPill /> : null}
      <AvatarMenu />
    </div>
  );
}

export function DatesPill() {
  const { filters, setFilters } = useAnalyticsFilters();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const from = formatScopeDate(filters.from);
  const to = formatScopeDate(filters.to);
  const label = from && to ? `${from} – ${to}` : from ? `From ${from}` : to ? `Until ${to}` : "All dates";
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Open date range filters: ${label}`}
        className="inline-flex min-h-0 items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-sm font-medium text-clear-text"
      >
        {label}
        <ClearIcon name="down" size={14} />
      </button>
      {open ? (
        <section role="dialog" aria-label="Date range filters" className="absolute right-0 z-30 mt-2 w-[290px] rounded-2xl bg-white p-3 shadow-card">
          <div className="grid gap-2">
            {(["from", "to"] as const).map((key) => (
              <label key={key} className="grid gap-1 text-xs font-medium text-ink-700">
                <span>{key === "from" ? "From" : "To"}</span>
                <input
                  type="date"
                  value={filters[key]}
                  onChange={(event) => setFilters((current) => ({ ...current, [key]: event.target.value }))}
                  className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                  aria-label={key === "from" ? "From date" : "To date"}
                />
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between gap-2">
            <button type="button" onClick={() => setFilters((current) => ({ ...current, from: "", to: "" }))} className="cl-btn grey" style={{ height: 34, fontSize: 13 }}>
              Clear
            </button>
            <button type="button" onClick={() => setOpen(false)} className="cl-btn" style={{ height: 34, fontSize: 13 }}>
              Done
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function AvatarMenu() {
  const { user, logout } = useRole();
  const { openGlobe, toggleSidebar, sidebarHidden } = useShellActions();
  if (!user) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="cl-avatar" aria-label={`Account: ${user.name}`} data-testid="header-avatar">
          {initialsOf(user.name)}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <div className="px-2 py-1.5 text-sm">
          <p className="font-medium text-ink-900">{user.name}</p>
          <p className="text-xs text-slate-500">{roleLabels[user.role]}</p>
        </div>
        <DropdownMenuItem asChild>
          <Link href="/settings/profile" className="flex items-center gap-2">
            <UserCircle className="h-4 w-4" /> Profile
          </Link>
        </DropdownMenuItem>
        <AccountSwitcherLinks userId={user.id} variant="menu" />
        {toggleSidebar ? (
          <DropdownMenuItem className="flex items-center gap-2" onSelect={() => toggleSidebar()}>
            <PanelLeft className="h-4 w-4" /> {sidebarHidden ? "Show menu" : "Hide menu"}
          </DropdownMenuItem>
        ) : null}
        {openGlobe ? (
          <DropdownMenuItem className="flex items-center gap-2" onSelect={() => openGlobe()}>
            <ClearIcon name="overview" size={16} /> Globe view
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          className="flex items-center gap-2"
          onSelect={(event) => {
            event.preventDefault();
            void logout();
          }}
        >
          <LogOut className="h-4 w-4" /> Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
