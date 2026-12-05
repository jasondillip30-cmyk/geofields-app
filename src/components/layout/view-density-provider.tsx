"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { useRole } from "@/components/layout/role-provider";
import {
  canShowDensitySwitch,
  DENSITY_MEDIA_QUERY,
  readStoredDensity,
  resolveViewDensity,
  viewDensityStorageKey,
  writeStoredDensity,
  type ViewDensity
} from "@/lib/view-density";

interface ViewDensityContextValue {
  /** What pages render: Simple on a phone, else the stored choice, else the role default. */
  density: ViewDensity;
  /** Viewport is at least 1024px (laptop). False before mount, so the first paint is the safe Simple one. */
  isWide: boolean;
  showSwitch: boolean;
  setDensity: (next: ViewDensity) => void;
}

const ViewDensityContext = createContext<ViewDensityContextValue>({
  density: "simple",
  isWide: false,
  showSwitch: false,
  setDensity: () => undefined
});

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function ViewDensityProvider({ children }: { children: ReactNode }) {
  const { role, user } = useRole();
  const userId = user?.id ?? null;
  const [isWide, setIsWide] = useState(false);
  const [stored, setStored] = useState<ViewDensity | null>(null);

  useEffect(() => {
    const query = window.matchMedia(DENSITY_MEDIA_QUERY);
    const update = () => setIsWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // Read the person's own choice (this browser, this user id). Another tab changing it arrives as a storage event.
  useEffect(() => {
    setStored(readStoredDensity(browserStorage(), userId));
    const key = viewDensityStorageKey(userId);
    if (!key) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setStored(readStoredDensity(browserStorage(), userId));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  const setDensity = useCallback(
    (next: ViewDensity) => {
      setStored(next);
      writeStoredDensity(browserStorage(), userId, next);
    },
    [userId]
  );

  const value = useMemo<ViewDensityContextValue>(
    () => ({
      density: resolveViewDensity({ role, stored, isWide }),
      isWide,
      showSwitch: canShowDensitySwitch({ isWide, hasUser: Boolean(userId) }),
      setDensity
    }),
    [isWide, role, setDensity, stored, userId]
  );

  return <ViewDensityContext.Provider value={value}>{children}</ViewDensityContext.Provider>;
}

export function useViewDensity() {
  return useContext(ViewDensityContext);
}
