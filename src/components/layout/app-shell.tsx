"use client";

import { Suspense, useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { AiCopilotProvider } from "@/components/layout/ai-copilot-context";
import { AnalyticsFiltersProvider } from "@/components/layout/analytics-filters-provider";
import { ChunkLoadRecovery } from "@/components/layout/chunk-load-recovery";
import { useRole } from "@/components/layout/role-provider";
import { PhoneTabBar } from "@/components/layout/phone-tab-bar";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { ViewDensityProvider } from "@/components/layout/view-density-provider";
import { WorkspaceLaunchLayer } from "@/components/layout/workspace-launch-layer";
import { WorkspaceModeRouteGuard } from "@/components/layout/workspace-mode-route-guard";
import { canUseLaunchGlobe } from "@/lib/auth/workspace-launch-access";
import { isAssistantExperienceEnabled, isWorkspaceLaunchEnabled } from "@/lib/feature-flags";
import { PlanStatusBanner } from "@/components/plans/plan-status-banner";
import { ShellActionsContext } from "@/components/clear/shell-actions";
import { isClearPage } from "@/lib/clear-pages";
import { cn } from "@/lib/utils";

const SIDEBAR_HIDDEN_STORAGE_KEY = "gf:sidebar-hidden";
const GlobalAiCopilot = dynamic(
  () => import("@/components/layout/global-ai-copilot").then((module) => module.GlobalAiCopilot),
  { ssr: false }
);
const CopilotActionContextToast = dynamic(
  () =>
    import("@/components/layout/copilot-action-context-toast").then(
      (module) => module.CopilotActionContextToast
    ),
  { ssr: false }
);

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { role } = useRole();
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [workspaceLaunchOpen, setWorkspaceLaunchOpen] = useState(false);
  const assistantExperienceEnabled = isAssistantExperienceEnabled();
  const workspaceLaunchEnabled = isWorkspaceLaunchEnabled();
  const canOpenLaunchGlobe = canUseLaunchGlobe(role);
  const clearPage = isClearPage(pathname);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.dataset.gfHydrated = "1";
    return () => {
      delete document.documentElement.dataset.gfHydrated;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const raw = window.sessionStorage.getItem(SIDEBAR_HIDDEN_STORAGE_KEY);
    setSidebarHidden(raw === "1");
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    window.sessionStorage.setItem(SIDEBAR_HIDDEN_STORAGE_KEY, sidebarHidden ? "1" : "0");
  }, [sidebarHidden]);

  useEffect(() => {
    setMobileSidebarOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    if (!mobileSidebarOpen) {
      document.body.style.overflow = "";
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileSidebarOpen]);

  useEffect(() => {
    if (!mobileSidebarOpen || typeof window === "undefined") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileSidebarOpen]);

  useEffect(() => {
    if (!workspaceLaunchEnabled) {
      return;
    }
    if (searchParams.get("launch") === "1") {
      if (canOpenLaunchGlobe) {
        setWorkspaceLaunchOpen(true);
      } else {
        setWorkspaceLaunchOpen(false);
      }
      const params = new URLSearchParams(searchParams.toString());
      params.delete("launch");
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    }
  }, [canOpenLaunchGlobe, pathname, router, searchParams, workspaceLaunchEnabled]);

  useEffect(() => {
    if (canOpenLaunchGlobe || !workspaceLaunchOpen) {
      return;
    }
    setWorkspaceLaunchOpen(false);
  }, [canOpenLaunchGlobe, workspaceLaunchOpen]);

  const handleSidebarToggle = () => {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) {
      setSidebarHidden((current) => !current);
      return;
    }
    setMobileSidebarOpen((current) => !current);
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-clear-page">
      <ShellActionsContext.Provider
        value={{
          openGlobe: workspaceLaunchEnabled && canOpenLaunchGlobe ? () => setWorkspaceLaunchOpen(true) : undefined,
          toggleSidebar: handleSidebarToggle,
          sidebarHidden
        }}
      >
      <ViewDensityProvider>
      <AnalyticsFiltersProvider>
        <AiCopilotProvider>
          <ChunkLoadRecovery />
          {workspaceLaunchEnabled && canOpenLaunchGlobe ? (
            <WorkspaceLaunchLayer
              open={workspaceLaunchOpen}
              onRequestClose={() => setWorkspaceLaunchOpen(false)}
            />
          ) : null}
          {mobileSidebarOpen ? (
            <button
              type="button"
              className="fixed inset-0 z-30 bg-slate-900/45 backdrop-blur-[1px] lg:hidden"
              aria-label="Close navigation menu"
              onClick={() => setMobileSidebarOpen(false)}
            />
          ) : null}
          <div className="flex min-h-screen flex-col lg:h-screen lg:min-h-0 lg:flex-row lg:overflow-hidden">
            <Suspense fallback={<div className="hidden w-60 bg-clear-page lg:block" />}>
              <Sidebar
                sidebarHidden={sidebarHidden}
                mobileOpen={mobileSidebarOpen}
                onRequestClose={() => setMobileSidebarOpen(false)}
              />
            </Suspense>
            <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-hidden">
              {clearPage ? null : (
                <Topbar
                  sidebarHidden={sidebarHidden}
                  onToggleSidebar={handleSidebarToggle}
                  onOpenWorkspaceLaunch={
                    canOpenLaunchGlobe ? () => setWorkspaceLaunchOpen(true) : undefined
                  }
                />
              )}
              <main
                id="gf-app-main-scroll"
                className={cn(
                  "flex-1 min-w-0 overflow-x-hidden lg:overflow-y-auto",
                  // Mockup shells: phone .phone padding 14px 16px (+14px status space), laptop .main padding 26px 40px 60px.
                  clearPage ? "px-4 pb-28 pt-7 lg:px-10 lg:pb-[60px] lg:pt-[26px]" : "px-4 pb-28 pt-5 md:px-6 md:pt-6 lg:px-7 lg:pb-7 lg:pt-7"
                )}
              >
                <div className="mx-auto w-full min-w-0 max-w-[1720px] [&>*]:min-w-0">
                  <WorkspaceModeRouteGuard>
                    <PlanStatusBanner />
                    {children}
                  </WorkspaceModeRouteGuard>
                </div>
              </main>
            </div>
          </div>
          {assistantExperienceEnabled ? <GlobalAiCopilot /> : null}
          {assistantExperienceEnabled ? <CopilotActionContextToast /> : null}
          <PhoneTabBar onOpenGlobe={canOpenLaunchGlobe ? () => setWorkspaceLaunchOpen(true) : undefined} />
        </AiCopilotProvider>
      </AnalyticsFiltersProvider>
      </ViewDensityProvider>
      </ShellActionsContext.Provider>
    </div>
  );
}
