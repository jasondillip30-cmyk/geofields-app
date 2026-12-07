import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";

interface CardProps {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
  onClick?: () => void;
  clickLabel?: string;
}

export function Card({ title, subtitle, children, className, action, onClick, clickLabel }: CardProps) {
  const interactive = Boolean(onClick);
  const compactSubtitle = subtitle ? compactHelperText(subtitle) : null;

  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if (!onClick) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, select, textarea, [data-card-ignore-click='true']")) {
      return;
    }
    onClick();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onClick) {
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    onClick();
  };

  return (
    <section
      className={cn(
        "gf-card",
        interactive &&
          "group cursor-pointer transition-shadow duration-200 ease-out hover:shadow-[0_2px_4px_rgba(0,0,0,0.06),0_14px_32px_rgba(0,0,0,0.10)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-link",
        className
      )}
      onClick={interactive ? handleClick : undefined}
      onKeyDown={interactive ? handleKeyDown : undefined}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? clickLabel || (title ? `${title} details` : "View details") : undefined}
    >
      {(title || compactSubtitle || action) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h3 className="text-base font-semibold tracking-tight text-ink-900 sm:text-[17px]">{title}</h3>}
            {compactSubtitle ? (
              <p
                className="mt-0.5 text-xs leading-4 text-slate-600"
                style={{
                  display: "-webkit-box",
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden"
                }}
              >
                {compactSubtitle}
              </p>
            ) : null}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function compactHelperText(value: string) {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (normalized.length <= 120) {
    return normalized;
  }
  return `${normalized.slice(0, 117).trimEnd()}...`;
}

interface MetricCardProps {
  label: string;
  value: string;
  change?: string;
  tone?: "neutral" | "good" | "warn" | "danger";
  href?: string;
  disabled?: boolean;
  ctaLabel?: string;
  ctaVariant?: "label" | "icon" | "none";
  /** Layout-only extras for the tile (for example a phone-only hide). */
  className?: string;
}

const toneClass: Record<NonNullable<MetricCardProps["tone"]>, string> = {
  neutral: "text-ink-700",
  good: "text-[#248a3d]",
  warn: "text-[#b25000]",
  danger: "text-[#d70015]"
};

export function MetricCard({
  label,
  value,
  change,
  tone = "neutral",
  href,
  disabled = false,
  ctaLabel = "View details",
  ctaVariant = "icon",
  className
}: MetricCardProps) {
  const interactive = Boolean(href) && !disabled;
  const content = (
    <>
      <p className="break-words text-[13px] font-semibold uppercase tracking-wide text-slate-600 sm:text-xs">{label}</p>
      <p className="mt-1.5 break-words text-2xl font-semibold tabular-nums tracking-tight text-ink-900 sm:text-[1.9rem]">{value}</p>
      {change && <p className={cn("mt-2 text-sm font-medium", toneClass[tone])}>{change}</p>}
      {!interactive && href && (
        <p className={cn("mt-3 text-xs font-medium", interactive ? "text-brand-700" : "text-slate-400")}>
          Unavailable
        </p>
      )}
      {interactive && href && ctaVariant === "label" && (
        <p className="mt-3 text-xs font-medium text-brand-700">{`${ctaLabel} →`}</p>
      )}
      {interactive && href && ctaVariant === "none" && <span className="sr-only">{ctaLabel}</span>}
    </>
  );

  if (interactive && href) {
    return (
      <Link
        href={href}
        className={cn("gf-tile group relative block cursor-pointer transition-shadow duration-200 ease-out hover:shadow-[0_2px_4px_rgba(0,0,0,0.06),0_14px_32px_rgba(0,0,0,0.10)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-link", className)}
      >
        {ctaVariant === "icon" && (
          <>
            <span
              aria-hidden
              className="pointer-events-none absolute right-3 top-3 text-sm text-brand-500/70 transition-colors transition-opacity duration-200 group-hover:text-brand-700 group-hover:opacity-100"
            >
              ↗
            </span>
            <span className="sr-only">{ctaLabel}</span>
          </>
        )}
        {content}
      </Link>
    );
  }

  return (
    <div className={cn("gf-tile", href && "opacity-75", className)}>
      {content}
    </div>
  );
}
