"use client";

import Link from "next/link";
import type { JSX } from "react";

import { cn } from "@/lib/utils";

export type StatStripItem = {
  key?: string;
  label: string;
  value: string;
  fullValue?: string;
  note?: string;
  noteTone?: "neutral" | "good" | "warn" | "danger";
  chip?: string;
  tone?: "neutral" | "good" | "warn" | "danger";
  href?: string;
  hero?: boolean;
};

type StatStripProps = {
  items: StatStripItem[];
  size?: "md" | "sm";
  phone?: "grid" | "list";
  phoneCols?: 2 | 3;
  ariaLabel?: string;
  className?: string;
  testId?: string;
};

function StatCell({ item }: { item: StatStripItem }) {
  const { label, value, fullValue, note, noteTone, chip, tone, href, hero } = item;
  const cellProps = {
    className: cn("gf-strip-cell", hero && "gf-strip-hero"),
    "data-stat-cell": "",
  };
  const content = (
    <>
      <span className="gf-strip-label" data-stat-label>{label}</span>
      <span className="gf-strip-reading">
        <span
          className={cn("gf-strip-value", tone === "danger" && "gf-strip-value-danger")}
          data-stat-value
          title={fullValue}
          aria-label={fullValue}
        >
          {value}
        </span>
        {chip && <span className="gf-strip-chip">{chip}</span>}
      </span>
      <span className="gf-strip-note" data-note-tone={noteTone}>
        {note && noteTone === "danger" && <span className="gf-strip-note-dot" aria-hidden="true" />}
        {note}
      </span>
    </>
  );

  return href !== undefined
    ? <Link {...cellProps} href={href}>{content}</Link>
    : <div {...cellProps}>{content}</div>;
}

export function StatStrip({
  items,
  size = "md",
  phone = "grid",
  phoneCols = 2,
  ariaLabel,
  className,
  testId,
}: StatStripProps): JSX.Element | null {
  if (items.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid={testId ?? "stat-strip"}
      className={cn(
        "gf-strip-card gf-strip-grid",
        size === "sm" && "gf-strip-small",
        phone === "list" && "gf-strip-list",
        phone === "grid" && phoneCols === 3 && "gf-strip-three-cols",
        className,
      )}
    >
      {items.map((item, index) => <StatCell key={item.key ?? index} item={item} />)}
    </div>
  );
}

type StatusBarProps = {
  title: string;
  hint?: string;
  segments: { key: string; label: string; count: number; tone: "good" | "idle" | "warn" | "danger" }[];
  activeKey?: string | null;
  onSelect?: (key: string) => void;
  interactive?: boolean;
};

export function StatusBar({ title, hint, segments, activeKey, onSelect, interactive = false }: StatusBarProps): JSX.Element {
  return (
    <section className="gf-strip-card gf-strip-status" data-testid="status-bar" aria-label={title}>
      <div className="gf-strip-status-header">
        <h2 className="gf-strip-status-title">{title}</h2>
        {hint && <span className="gf-strip-status-hint">{hint}</span>}
      </div>
      <div className="gf-strip-status-track" aria-hidden="true">
        {segments.filter(({ count }) => count > 0).map(({ key, count, tone }) => (
          <span key={key} className="gf-strip-status-color" data-status-tone={tone} style={{ flexGrow: count }} />
        ))}
      </div>
      <div className="gf-strip-status-legend">
        {segments.map(({ key, label, count, tone }) => {
          const active = key === activeKey;
          const entryProps = {
            className: cn("gf-strip-status-entry", active && "gf-strip-status-active"),
            "data-status-key": key,
          };
          const content = (
            <>
              <span className="gf-strip-status-marker gf-strip-status-color" data-status-tone={tone} aria-hidden="true" />
              <span>{label} {count}</span>
            </>
          );

          return interactive ? (
            <button key={key} {...entryProps} type="button" aria-pressed={active} onClick={() => onSelect?.(key)}>
              {content}
            </button>
          ) : <span key={key} {...entryProps}>{content}</span>;
        })}
      </div>
    </section>
  );
}
