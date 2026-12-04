import type { NextRequest } from "next/server";
import { safetyActor, safetyFailure, safetyResponse } from "@/lib/safety-incident-server";
import { injuryRatesFor } from "@/lib/safety/hours-server";
import { withCompanyRequest } from "@/lib/db/company-context";

// LTIFR / TRIFR for a period (dec4 spec §4): counts, hours, the source used, and both rates ("n/a" when hours are missing or zero).
async function handleGET(request: NextRequest) {
  try {
    const actor = await safetyActor(request);
    const q = request.nextUrl.searchParams;
    return safetyResponse({ data: await injuryRatesFor(actor, { periodStart: q.get("from"), periodEnd: q.get("to"), projectId: q.get("projectId") }) });
  } catch (error) { return safetyFailure(error); }
}

export const GET = withCompanyRequest(handleGET);
