"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { PlodFormFromController } from "@/app/plod/plod-form-from-controller";
import { usePlodEntryController } from "@/app/plod/use-plod-entry-controller";
import { useRole } from "@/components/layout/role-provider";
import { projectOperationsLabel } from "@/lib/project-operations-label";

type SpendingDrillingEntryModalProps = {
  open: boolean;
  projectId: string;
  reportsHref: string;
  onClose: () => void;
  onSaved: () => void;
};

export function SpendingDrillingEntryModal({
  open,
  projectId,
  reportsHref,
  onClose,
  onSaved
}: SpendingDrillingEntryModalProps) {
  const areaLabel = projectOperationsLabel(useRole().role);
  const plod = usePlodEntryController({ open, projectId, onSaved, onClose });
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="fixed inset-0 m-auto h-dvh max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-white p-0 text-ink-900 backdrop:bg-slate-900/45 sm:h-[calc(100dvh-2rem)] sm:w-[min(1100px,96vw)] sm:rounded-2xl sm:border sm:border-slate-200 sm:shadow-2xl"
    >
      <div className="px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
        <div className="sticky top-0 z-10 mb-3 flex items-center justify-between gap-3 border-b border-slate-100 bg-white py-2 sm:py-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {areaLabel} / Drilling reports
            </p>
            <h2 id={titleId} className="text-lg font-semibold text-ink-900">New drilling report</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        {plod.referencesLoading ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
            Loading drilling report form...
          </div>
        ) : (
          <PlodFormFromController plod={plod} reportsHref={reportsHref} />
        )}
      </div>
    </dialog>
  );
}
