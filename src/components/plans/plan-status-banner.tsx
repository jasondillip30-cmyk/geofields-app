"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** Admin-visible trial countdown (hidden for Pilot users). Silent when the flag is off (API 404). */
export function PlanStatusBanner() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/plans", { credentials: "include", cache: "no-store" }).catch(() => null);
      if (!res || res.status === 404 || !res.ok) return;
      const json = (await res.json()) as { data?: { access?: { kind?: string }; daysLeft?: number | null; countdownVisible?: boolean } };
      const data = json.data;
      if (!data) return;
      if (data.countdownVisible && data.daysLeft != null) {
        setText(`Your trial has ${data.daysLeft} day${data.daysLeft === 1 ? "" : "s"} left. Upgrade anytime.`);
      } else if (data.access?.kind === "read_only") {
        setText("Your trial has ended. This company is read-only. Viewing and exports still work.");
      } else if (data.access?.kind === "choose_plan") {
        setText("The complimentary pilot has ended. Choose a plan to continue.");
      } else if (data.access?.kind === "sandbox") {
        setText("This company is in the free setup sandbox. Start a trial when you are ready for live work.");
      }
    })();
  }, []);
  if (!text) return null;
  return (
    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-ink-800">
      {text}{" "}
      <Link className="font-medium underline" href="/choose-plan">Choose a plan</Link>
    </div>
  );
}
