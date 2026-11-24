"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { AccessGate } from "@/components/layout/access-gate";
import { GlobeInteractive } from "@/components/ui/cobe-globe-interactive";
import { canAccess } from "@/lib/auth/permissions";
import {
  buildWorkshopScopedHref,
  canUseWorkshopFromLaunch,
  canUnlockAllProjectsFromLaunch,
  resolveProjectLaunchDestination,
  resolveWorkshopLaunchDestination
} from "@/lib/auth/workspace-launch-access";
import { useRole } from "@/components/layout/role-provider";
import { navigateWithSheetTransition } from "@/lib/sheet-transition";
import { applyScopeIntentToSession } from "@/lib/analytics-scope";
import { advanceLaunchWheelGesture, EMPTY_LAUNCH_WHEEL_GESTURE, launchWheelPixels } from "@/lib/workspace-launch-gesture";
import {
  buildDeterministicProjectMarkers,
  FALLBACK_WORKSPACE_MARKERS,
  type WorkspaceLaunchMarker
} from "@/lib/workspace-launch-markers";

interface ApiProjectRow {
  id: string;
  name: string;
  status?: string | null;
}

const BOTTOM_EDGE_SWIPE_ZONE_PX = 96;
let safeAreaProbeElement: HTMLDivElement | null = null;

export function WorkspaceLaunchClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { role } = useRole();
  const [markers, setMarkers] = useState<WorkspaceLaunchMarker[]>(FALLBACK_WORKSPACE_MARKERS);
  const [hasLiveProjectMarkers, setHasLiveProjectMarkers] = useState(false);
  const hasTriggeredWheelNavigation = useRef(false);
  const wheelGestureRef = useRef(EMPTY_LAUNCH_WHEEL_GESTURE);
  const touchStartY = useRef<number | null>(null);
  const touchLastY = useRef<number | null>(null);
  const touchMoved = useRef(false);
  const suppressMarkerClicksUntilRef = useRef(0);
  const touchStartedOnInteractiveControl = useRef(false);
  const touchGestureArmed = useRef(false);

  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadProjectNodes() {
      try {
        const response = await fetch("/api/projects", { cache: "no-store", signal: controller.signal });
        if (!response.ok) {
          setMarkers(FALLBACK_WORKSPACE_MARKERS);
          setHasLiveProjectMarkers(false);
          return;
        }
        const payload = (await response.json()) as { data?: ApiProjectRow[] };
        const projects = Array.isArray(payload.data) ? payload.data : [];
        const projectMarkers = buildDeterministicProjectMarkers(projects);
        if (projectMarkers.length === 0) {
          setMarkers(FALLBACK_WORKSPACE_MARKERS);
          setHasLiveProjectMarkers(false);
          return;
        }

        if (!cancelled) {
          setMarkers(projectMarkers);
          setHasLiveProjectMarkers(true);
        }
      } catch {
        if (!cancelled) {
          setMarkers(FALLBACK_WORKSPACE_MARKERS);
          setHasLiveProjectMarkers(false);
        }
      } finally {
        // no blocking loader on globe launch
      }
    }

    void loadProjectNodes();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const querySuffix = useMemo(() => {
    const query = new URLSearchParams();
    if (from) {
      query.set("from", from);
    }
    if (to) {
      query.set("to", to);
    }
    const serialized = query.toString();
    return serialized ? `&${serialized}` : "";
  }, [from, to]);
  const canUseWorkshopEntry = useMemo(() => canUseWorkshopFromLaunch(role), [role]);
  const canUnlockAllProjects = useMemo(() => canUnlockAllProjectsFromLaunch(role), [role]);

  const getAllProjectsDestination = useCallback(() => {
    if (role && canAccess(role, "dashboard:view")) {
      return "/";
    }
    if (role && canAccess(role, "projects:view")) {
      return "/projects";
    }
    return "/rigs";
  }, [role]);

  const getAllProjectsHref = useCallback(() => {
    const destination = getAllProjectsDestination();
    return `${destination}?workspace=all-projects&projectId=all${querySuffix}`;
  }, [getAllProjectsDestination, querySuffix]);

  const handleOpenAllProjectsWithTransition = useCallback(() => {
    applyScopeIntentToSession({
      workspaceMode: "all-projects",
      projectId: "all",
      clientId: "all",
      rigId: "all",
      from,
      to
    });
    navigateWithSheetTransition({
      direction: "up",
      onNavigate: () => router.push(getAllProjectsHref())
    });
  }, [from, getAllProjectsHref, router, to]);

  const handleOpenWorkshop = useCallback(() => {
    if (!canUseWorkshopEntry) {
      return;
    }
    applyScopeIntentToSession({
      workspaceMode: "workshop",
      projectId: "all",
      clientId: "all",
      rigId: "all",
      from,
      to
    });
    const destination = resolveWorkshopLaunchDestination(role);
    router.push(buildWorkshopScopedHref(destination, { from, to }));
  }, [canUseWorkshopEntry, from, role, router, to]);

  const buildProjectScopedHref = useCallback(
    (projectId: string) => {
      const params = new URLSearchParams();
      params.set("workspace", "project");
      params.set("projectId", projectId);
      params.set("clientId", "all");
      params.set("rigId", "all");
      if (from) {
        params.set("from", from);
      }
      if (to) {
        params.set("to", to);
      }
      const destination = resolveProjectLaunchDestination(role);
      return `${destination}?${params.toString()}`;
    },
    [from, role, to]
  );

  const markerSelectableById = useMemo(
    () => Object.fromEntries(markers.map((marker) => [marker.id, hasLiveProjectMarkers])),
    [hasLiveProjectMarkers, markers]
  );

  const handleProjectMarkerSelect = useCallback(
    (markerId: string) => {
      if (!hasLiveProjectMarkers) {
        return;
      }
      const marker = markers.find((entry) => entry.id === markerId);
      if (!marker) {
        return;
      }
      const projectId = marker.id;
      applyScopeIntentToSession({
        workspaceMode: "project",
        projectId,
        clientId: "all",
        rigId: "all",
        from,
        to
      });
      navigateWithSheetTransition({
        direction: "up",
        onNavigate: () => router.push(buildProjectScopedHref(projectId))
      });
    },
    [buildProjectScopedHref, from, hasLiveProjectMarkers, markers, router, to]
  );

  const processWheelUnlock = useCallback(
    (event: WheelEvent) => {
      if (!canUnlockAllProjects) {
        return;
      }
      if (hasTriggeredWheelNavigation.current || isInteractiveGestureTarget(event.target)) {
        return;
      }
      const pixels = launchWheelPixels(event, window.innerHeight);
      if (!pixels) {
        return;
      }
      event.preventDefault();
      wheelGestureRef.current = advanceLaunchWheelGesture(wheelGestureRef.current, pixels, Date.now());
      if (wheelGestureRef.current.distance < 90) {
        return;
      }

      wheelGestureRef.current = EMPTY_LAUNCH_WHEEL_GESTURE;
      hasTriggeredWheelNavigation.current = true;
      handleOpenAllProjectsWithTransition();
      window.setTimeout(() => {
        hasTriggeredWheelNavigation.current = false;
        wheelGestureRef.current = EMPTY_LAUNCH_WHEEL_GESTURE;
      }, 600);
    },
    [canUnlockAllProjects, handleOpenAllProjectsWithTransition]
  );

  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    if (!canUnlockAllProjects) {
      touchStartY.current = null;
      touchLastY.current = null;
      touchMoved.current = false;
      touchStartedOnInteractiveControl.current = false;
      touchGestureArmed.current = false;
      return;
    }
    const startY = event.touches[0]?.clientY ?? null;
    touchStartY.current = startY;
    touchLastY.current = startY;
    touchMoved.current = false;
    touchStartedOnInteractiveControl.current = isInteractiveGestureTarget(event.target);
    touchGestureArmed.current = false;
    if (
      touchStartedOnInteractiveControl.current ||
      startY === null ||
      !isWithinBottomEdgeGestureZone(startY)
    ) {
      return;
    }
    touchGestureArmed.current = true;
  }, [canUnlockAllProjects]);

  const handleTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const currentY = event.touches[0]?.clientY ?? null;
    if (currentY === null) {
      return;
    }
    touchLastY.current = currentY;
    if (touchStartY.current !== null && Math.abs(currentY - touchStartY.current) > 2) {
      touchMoved.current = true;
    }
  }, []);

  const finalizeTouchUnlock = useCallback(
    (touchEndY: number | null) => {
      if (!canUnlockAllProjects) {
        touchMoved.current = false;
        touchStartY.current = null;
        touchLastY.current = null;
        touchStartedOnInteractiveControl.current = false;
        touchGestureArmed.current = false;
        return;
      }
      if (hasTriggeredWheelNavigation.current) {
        return;
      }
      const startY = touchStartY.current;
      const resolvedTouchEndY = typeof touchEndY === "number" ? touchEndY : touchLastY.current;
      if (touchMoved.current) {
        suppressMarkerClicksUntilRef.current = Date.now() + 420;
      }
      touchMoved.current = false;
      touchStartY.current = null;
      touchLastY.current = null;
      const startedOnInteractive = touchStartedOnInteractiveControl.current;
      const wasArmed = touchGestureArmed.current;
      touchStartedOnInteractiveControl.current = false;
      touchGestureArmed.current = false;
      if (startY === null || startedOnInteractive || !wasArmed) {
        return;
      }
      const delta = startY - (typeof resolvedTouchEndY === "number" ? resolvedTouchEndY : startY);
      if (delta < 72) {
        return;
      }

      hasTriggeredWheelNavigation.current = true;
      handleOpenAllProjectsWithTransition();
      window.setTimeout(() => {
        hasTriggeredWheelNavigation.current = false;
        wheelGestureRef.current = EMPTY_LAUNCH_WHEEL_GESTURE;
      }, 700);
    },
    [canUnlockAllProjects, handleOpenAllProjectsWithTransition]
  );

  const handleTouchEnd = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      finalizeTouchUnlock(event.changedTouches[0]?.clientY ?? null);
    },
    [finalizeTouchUnlock]
  );

  const handleTouchCancel = useCallback(() => {
    touchStartY.current = null;
    touchLastY.current = null;
    touchMoved.current = false;
    touchStartedOnInteractiveControl.current = false;
    touchGestureArmed.current = false;
  }, []);

  const isMarkerClickSuppressed = useCallback(
    () => Date.now() < suppressMarkerClicksUntilRef.current,
    []
  );

  useEffect(() => {
    const handleWindowTouchEnd = (event: TouchEvent) => {
      finalizeTouchUnlock(event.changedTouches[0]?.clientY ?? null);
    };
    const handleWindowTouchCancel = () => {
      touchStartY.current = null;
      touchLastY.current = null;
      touchMoved.current = false;
      touchStartedOnInteractiveControl.current = false;
      touchGestureArmed.current = false;
    };
    window.addEventListener("touchend", handleWindowTouchEnd, { passive: true });
    window.addEventListener("touchcancel", handleWindowTouchCancel, { passive: true });
    return () => {
      window.removeEventListener("touchend", handleWindowTouchEnd);
      window.removeEventListener("touchcancel", handleWindowTouchCancel);
    };
  }, [finalizeTouchUnlock]);

  useEffect(() => {
    const handleWindowWheel = (event: WheelEvent) => {
      processWheelUnlock(event);
    };
    window.addEventListener("wheel", handleWindowWheel, { passive: false });
    return () => {
      window.removeEventListener("wheel", handleWindowWheel);
    };
  }, [processWheelUnlock]);

  return (
    <AccessGate permission="rigs:view">
      <main
        className="relative flex min-h-screen flex-col items-center justify-center bg-app-gradient px-4 py-8"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        <div className="w-full max-w-3xl">
          <h1 className="mb-5 text-center font-display text-2xl text-ink-900 md:text-[32px]">
            Choose your operations view
          </h1>
          <GlobeInteractive
            markers={markers}
            markerSelectableById={markerSelectableById}
            isMarkerClickSuppressed={isMarkerClickSuppressed}
            onWorkshopClick={canUseWorkshopEntry ? handleOpenWorkshop : undefined}
            onMarkerSelect={handleProjectMarkerSelect}
            className="mx-auto !max-w-[min(640px,calc(100svh-190px))]"
          />
          {canUnlockAllProjects && (
            <div className="relative z-50 mt-3 flex justify-center">
              <button type="button" className="gf-btn-secondary min-h-11" onClick={handleOpenAllProjectsWithTransition}>
                All projects
              </button>
            </div>
          )}
        </div>
        {canUnlockAllProjects ? (
          <>
            <div
              data-testid="workspace-launch-gesture-zone"
              className="absolute inset-x-0 bottom-0 z-40"
              style={{
                height: `calc(${BOTTOM_EDGE_SWIPE_ZONE_PX}px + env(safe-area-inset-bottom) + 16px)`,
                touchAction: "none"
              }}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 z-50 flex justify-center pb-3"
              style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 10px)" }}
            >
              <span
                data-testid="workspace-launch-swipe-handle"
                className="h-1.5 w-28 rounded-full bg-slate-900/35 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.35)]"
              />
            </div>
          </>
        ) : null}
      </main>
    </AccessGate>
  );
}

function isInteractiveGestureTarget(target: EventTarget | null) {
  const element = target as Element | null;
  if (!element) {
    return false;
  }
  return Boolean(
    element.closest(
      "input, textarea, select, button, a, [role='button'], [contenteditable='true'], [data-marker-id], [data-testid='workspace-launch-workshop-button'], [data-workspace-launch-ignore-unlock='true']"
    )
  );
}

function isWithinBottomEdgeGestureZone(clientY: number) {
  if (typeof window === "undefined" || !Number.isFinite(clientY)) {
    return false;
  }
  const safeAreaInset = readSafeAreaInsetBottom();
  const startY = window.innerHeight - (BOTTOM_EDGE_SWIPE_ZONE_PX + safeAreaInset);
  return clientY >= Math.max(0, startY);
}

function readSafeAreaInsetBottom() {
  if (typeof window === "undefined" || typeof document === "undefined" || !document.body) {
    return 0;
  }
  if (!safeAreaProbeElement) {
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.position = "fixed";
    probe.style.pointerEvents = "none";
    probe.style.visibility = "hidden";
    probe.style.height = "0";
    probe.style.paddingBottom = "env(safe-area-inset-bottom)";
    document.body.appendChild(probe);
    safeAreaProbeElement = probe;
  }
  const computed = window.getComputedStyle(safeAreaProbeElement);
  const parsed = Number.parseFloat(computed.paddingBottom || "0");
  return Number.isFinite(parsed) ? parsed : 0;
}
