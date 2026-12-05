import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { changeSetupStep, getSetupChecklist, SetupStepError } from "@/lib/company-setup/server";
import { isOptionalSetupStep, type SetupAction } from "@/lib/company-setup/wizard";
import { withCompanyRequest } from "@/lib/db/company-context";

// Setup wizard and dashboard checklist (post-launch item 3, Jason Dec 5) for the company of the session. Admin only
// (settings:manage). GET: steps with done/skipped/left (done from real rows). POST { step, action }: "skip" or
// "resume" an optional step, or "import_requested" for the import step. Company details can never be skipped.
// A company without a wizard row (company #1) answers { applicable: false }.
const ACTIONS: ReadonlySet<string> = new Set(["skip", "resume", "import_requested"]);

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  return NextResponse.json({ data: await getSetupChecklist() }, { headers: { "Cache-Control": "no-store" } });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  const body = (await request.json().catch(() => null)) as { step?: unknown; action?: unknown } | null;
  if (body?.step === "details") return NextResponse.json({ message: "Company details are required and cannot be skipped." }, { status: 400 });
  if (!isOptionalSetupStep(body?.step)) return NextResponse.json({ message: "Unknown setup step." }, { status: 400 });
  if (typeof body?.action !== "string" || !ACTIONS.has(body.action)) return NextResponse.json({ message: "Unknown action." }, { status: 400 });
  if (body.action === "import_requested" && body.step !== "import") return NextResponse.json({ message: "Only the import step can be marked as sent." }, { status: 400 });
  try {
    const data = await changeSetupStep({ step: body.step, action: body.action as SetupAction, actorId: auth.session.userId });
    return NextResponse.json({ data });
  } catch (error) {
    if (error instanceof SetupStepError) return NextResponse.json({ message: error.message }, { status: error.status });
    throw error;
  }
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
