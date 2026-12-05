"use client";

import { Minus, Plus } from "lucide-react";

import { canStepDown, canStepUp, stepHoursText } from "@/lib/plod-stepper";

/** An hours stepper: - and + buttons around a numeric field (Redesign A plod form). The value stays a string, as the form state keeps it. */
export function HoursStepper({ label, value, onChange, hint }: { label: string; value: string; onChange: (next: string) => void; hint?: string }) {
  return (
    <div className="text-sm text-ink-700">
      <span className="mb-1 block font-medium text-clear-text">{label}</span>
      <div className="flex items-center gap-1 rounded-full bg-clear-page p-1">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          disabled={!canStepDown(value)}
          onClick={() => onChange(stepHoursText(value, -1))}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-clear-text shadow-sm disabled:opacity-40"
        >
          <Minus className="h-4 w-4" />
        </button>
        <input
          type="number"
          inputMode="decimal"
          step="any"
          min={0}
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 min-w-0 flex-1 border-0 bg-transparent text-center text-xl font-semibold tabular-nums shadow-none focus:ring-0"
        />
        <button
          type="button"
          aria-label={`Increase ${label}`}
          disabled={!canStepUp(value)}
          onClick={() => onChange(stepHoursText(value, 1))}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black text-white disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
      {hint ? <span className="mt-1 block text-xs text-clear-muted">{hint}</span> : null}
    </div>
  );
}
