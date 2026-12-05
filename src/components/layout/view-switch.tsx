"use client";

import { useViewDensity } from "@/components/layout/view-density-provider";
import { cn } from "@/lib/utils";
import { VIEW_DENSITIES, type ViewDensity } from "@/lib/view-density";

const LABELS: Record<ViewDensity, string> = { simple: "Simple", detailed: "Detailed" };

/**
 * Header segmented control "Simple | Detailed" (Redesign A section 8). Rendered only from 1024px and for a signed-in user; the `hidden lg:inline-flex`
 * class is a second guard so it can never paint on a phone before the media query has run.
 */
export function ViewSwitch({ className }: { className?: string }) {
  const { density, showSwitch, setDensity } = useViewDensity();
  if (!showSwitch) return null;
  return (
    <div
      role="radiogroup"
      aria-label="Page view"
      data-testid="view-switch"
      className={cn("hidden items-center rounded-full bg-clear-page p-0.5 lg:inline-flex", className)}
    >
      {VIEW_DENSITIES.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={density === option}
          onClick={() => setDensity(option)}
          className={cn(
            "rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors",
            density === option ? "bg-black text-white shadow-sm" : "text-clear-muted hover:text-clear-text"
          )}
        >
          {LABELS[option]}
        </button>
      ))}
    </div>
  );
}
