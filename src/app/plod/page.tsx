import { Suspense } from "react";

import { requirePagePermission } from "@/lib/auth/page-session";

import { PlodPageClient } from "./plod-page-client";

export const dynamic = "force-dynamic";

// Redesign A rework: "Log today's plod" as its own page (the approved mockup plod-phone / plod-desktop), for anyone who may submit a plod.
export default async function PlodPage() {
  await requirePagePermission("drilling:submit");
  return (
    <Suspense fallback={null}>
      <PlodPageClient />
    </Suspense>
  );
}
