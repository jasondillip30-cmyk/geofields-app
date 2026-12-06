"use client";

import { useEffect, useRef } from "react";

/**
 * Scout F-RA12: the plod form's refusal (empty plod, already logged, ...) as an alert that brings itself into view. On a phone the "Submit for approval"
 * bar is fixed to the bottom, so an alert just above it in the page can sit underneath it; scroll-mb keeps it clear of the bar when it is scrolled to.
 * The effect also re-runs when a submit finishes (formSaving flips), so the same message twice in a row is shown again.
 */
export function PlodFormError({ message, saving }: { message: string; saving: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saving) return;
    ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [message, saving]);
  return (
    <div ref={ref} role="alert" className="mt-3 scroll-mb-[130px] rounded-[14px] bg-[#ffe9e7] px-4 py-3 text-sm text-[#c4261c]">
      {message}
    </div>
  );
}
