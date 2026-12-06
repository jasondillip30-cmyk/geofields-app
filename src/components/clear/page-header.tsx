"use client";

// The mockup page header (round1 build.py topbar(): `.top` = title 34px + muted sub on the left, controls on the right; margin-bottom 22px).
// Phones show the same large title and sub without the controls (the mockups have none there).
import Link from "next/link";
import type { ReactNode } from "react";

import { ClearIcon } from "@/components/clear/clear-icon";
import { HeaderControls } from "@/components/clear/header-controls";

export function ClearPageHeader({
  title,
  sub,
  back,
  eyebrow,
  controls = true,
  dates = true,
  viewSwitch = true,
  action,
  className
}: {
  title: ReactNode;
  sub?: ReactNode;
  back?: { href: string; label: string };
  eyebrow?: ReactNode;
  controls?: boolean;
  dates?: boolean;
  viewSwitch?: boolean;
  /** The page's one main action (laptop only, left of the controls; phones place their own full-width button). */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mb-[22px] flex items-center justify-between gap-4 ${className ?? ""}`} data-testid="clear-page-header">
      <div className="min-w-0">
        {back ? (
          <Link href={back.href} className="cl-sub mb-1 flex items-center gap-1">
            <ClearIcon name="chev" size={16} style={{ transform: "rotate(180deg)" }} />
            {back.label}
          </Link>
        ) : null}
        {eyebrow ? <div className="cl-sub mb-0.5">{eyebrow}</div> : null}
        <h1 className="cl-h-large">{title}</h1>
        {sub ? <div className="cl-sub mt-0.5">{sub}</div> : null}
      </div>
      {action || controls ? (
        <div className="flex shrink-0 items-center gap-3">
          {action ? <div className="hidden lg:block">{action}</div> : null}
          {controls ? <HeaderControls dates={dates} viewSwitch={viewSwitch} /> : null}
        </div>
      ) : null}
    </div>
  );
}
