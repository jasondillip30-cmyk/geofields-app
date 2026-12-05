"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** Trial / payment / pilot status. Silent when the flag is off (API 404). */
export function PlanStatusBanner() {
  const [text, setText] = useState<string | null>(null);
  const [pilotUntil, setPilotUntil] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/plans/status", { credentials: "include", cache: "no-store" }).catch(() => null);
      if (!res || res.status === 404 || !res.ok) return;
      const json = (await res.json()) as {
        data?: { kind?: string; reason?: string | null; endsAt?: string | null };
      };
      const data = json.data;
      if (!data) return;
      if (data.kind === "pilot") {
        setPilotUntil(data.endsAt ? new Date(data.endsAt).toLocaleDateString() : "the scheduled end date");
        return;
      }
      if (data.kind === "trial" && data.endsAt) {
        const daysLeft = Math.max(0, Math.ceil((new Date(data.endsAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
        setText(`Your trial has ${daysLeft} day${daysLeft === 1 ? "" : "s"} left. Upgrade anytime.`);
      } else if (data.kind === "read_only" && data.reason === "payment_lapsed") {
        setText("This company is read-only because payment has lapsed. Viewing and exports still work.");
      } else if (data.kind === "read_only") {
        setText("Your trial has ended. This company is read-only. Viewing and exports still work.");
      } else if (data.kind === "choose_plan") {
        setText("The complimentary pilot has ended. Choose a plan to continue.");
      } else if (data.kind === "sandbox") {
        setText("This company is in the free setup sandbox. Start a trial when you are ready for live work.");
      }
    })();
  }, []);
  if (pilotUntil) {
    return (
      <div className="mb-4">
        <span className="inline-flex items-center rounded-full bg-brand-50 px-3 py-1 text-sm font-medium text-brand-800">
          Pilot until {pilotUntil}
        </span>
      </div>
    );
  }
  if (!text) return null;
  return (
    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-ink-800">
      {text}{" "}
      <Link className="font-medium underline" href="/choose-plan">Choose a plan</Link>
    </div>
  );
}
