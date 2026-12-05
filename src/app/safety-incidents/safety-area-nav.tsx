"use client";

import Link from "next/link";

const items = [
  { href: "/safety-incidents", label: "Incidents", key: "incidents" },
  { href: "/safety-incidents/hours", label: "Hours and rates", key: "hours" }
] as const;

export function SafetyAreaNav({ current }: { current: "incidents" | "hours" }) {
  return (
    <nav aria-label="Safety" className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-3 text-sm font-semibold text-white"
                : "inline-flex min-h-11 items-center rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-ink-800"
            }
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
