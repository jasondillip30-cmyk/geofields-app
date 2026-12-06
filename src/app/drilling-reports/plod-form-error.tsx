"use client";

import { useEffect, useRef } from "react";

import { formatProjectStatus } from "./drilling-reports-page-utils";

/** Turn the known API refusal into the plain sentence the crew sees. Other messages stay as they are. */
export function plainPlodMessage(message: string, projectStatus?: string | null): string {
  if (/Only ACTIVE projects can receive daily drilling reports/i.test(message)) {
    const status = projectStatus ? formatProjectStatus(projectStatus) : "On Hold";
    return `This project is ${status}, so plods can't be added`;
  }
  return message;
}

/**
 * Scout F-RA12: the plod form's refusal (empty plod, already logged, ...) as an alert that brings itself into view. On a phone the "Submit for approval"
 * bar is fixed to the bottom, so an alert just above it in the page can sit underneath it; scroll-mb keeps it clear of the bar when it is scrolled to.
 * The effect also re-runs when a submit finishes (formSaving flips), so the same message twice in a row is shown again.
 */
export function PlodFormError({
  message,
  saving,
  scroll = true
}: {
  message: string;
  saving: boolean;
  scroll?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scroll || saving) return;
    ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [message, saving, scroll]);
  return (
    <div ref={ref} role="alert" className="mt-3 scroll-mb-[130px] rounded-[14px] bg-[#ffe9e7] px-4 py-3 text-sm text-[#c4261c]">
      {message}
    </div>
  );
}
