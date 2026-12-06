"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { ClearIcon } from "@/components/clear/clear-icon";

const DrillingEntry = dynamic(() =>
  import("@/app/spending/spending-drilling-entry-modal").then((module) => module.SpendingDrillingEntryModal)
);

/**
 * The overview's ONE main action (mockups round1 after/project-*.png): "+ Record drilling" top right on a laptop (variant "header"),
 * a full-width 54px blue button on a phone (variant "phone"). The offline shift log is a row in the links list, not a link under this button.
 */
export function ProjectRecordDrilling({
  projectId,
  reportsHref,
  variant
}: {
  projectId: string;
  reportsHref: string;
  variant: "header" | "phone";
}) {
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  return (
    <div className={variant === "phone" ? "lg:hidden" : "relative"}>
      <button
        type="button"
        className={variant === "phone" ? "cl-btn lg" : "cl-btn"}
        onClick={() => { setSubmitted(false); setOpen(true); }}
      >
        {variant === "header" ? <ClearIcon name="plus" size={18} /> : null}
        Record drilling
      </button>
      {submitted && (
        <p
          role="status"
          className={variant === "phone" ? "mt-2 text-sm text-[#1f7a3a]" : "absolute right-0 top-full z-10 mt-2 w-72 rounded-xl bg-white p-3 text-sm text-[#1f7a3a] shadow-card"}
        >
          Report submitted for approval. It will count toward revenue after approval.
        </p>
      )}
      {open && (
        <DrillingEntry
          open={open}
          projectId={projectId}
          reportsHref={reportsHref}
          onClose={() => setOpen(false)}
          onSaved={() => setSubmitted(true)}
        />
      )}
    </div>
  );
}
