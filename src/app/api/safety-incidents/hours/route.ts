import type { NextRequest } from "next/server";
import { SafetyInputError, safetyActor, safetyBody, safetyFailure, safetyResponse } from "@/lib/safety-incident-server";
import { deleteManualHours, listManualHours, saveManualHours } from "@/lib/safety/hours-server";
import { withCompanyRequest } from "@/lib/db/company-context";

// Manual hours worked for LTIFR / TRIFR (dec4 spec §4). Admin or safety reviewer only; audited; tenant-scoped.
async function handleGET(request: NextRequest) {
  try {
    const actor = await safetyActor(request);
    return safetyResponse({ data: await listManualHours(actor, request.nextUrl.searchParams.get("projectId") || null) });
  } catch (error) { return safetyFailure(error); }
}

async function handlePUT(request: NextRequest) {
  try {
    const actor = await safetyActor(request);
    const result = await saveManualHours(actor, await safetyBody(request));
    return safetyResponse({ data: result.row }, result.created ? 201 : 200);
  } catch (error) { return safetyFailure(error); }
}

async function handleDELETE(request: NextRequest) {
  try {
    const actor = await safetyActor(request);
    const id = request.nextUrl.searchParams.get("id");
    if (!id) throw new SafetyInputError("Choose the figure to remove.");
    return safetyResponse({ data: await deleteManualHours(actor, id) });
  } catch (error) { return safetyFailure(error); }
}

export const GET = withCompanyRequest(handleGET);
export const PUT = withCompanyRequest(handlePUT);
export const DELETE = withCompanyRequest(handleDELETE);
