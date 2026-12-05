"use client";

import type { ReactNode } from "react";

import { useViewDensity } from "@/components/layout/view-density-provider";

/**
 * Shows the Simple or the Detailed layout of the same page (Redesign A section 8). Both nodes are built on the server with the same permission and
 * cost-visibility decisions, so Detailed carries no money Simple could not: this only chooses how much to show. Phones are always Simple.
 */
export function DensityView({ simple, detailed }: { simple: ReactNode; detailed: ReactNode }) {
  const { density } = useViewDensity();
  return <>{density === "detailed" ? detailed : simple}</>;
}
