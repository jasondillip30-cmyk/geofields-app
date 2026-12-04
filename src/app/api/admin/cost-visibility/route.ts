import { NextResponse, type NextRequest } from "next/server";

import { validateSettingChangeBody } from "@/lib/app-settings/write";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { changeCostVisibility, isCostRole, readCostVisibility } from "@/lib/cost-visibility-server";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

// dec4 §1 cost toggle: Admin only (settings:manage, role re-checked). This route never depends on the cost toggle itself, so an Admin who
// hid costs from the Admin role can always turn them back on.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can view this setting." }, { status: 403, headers: NO_STORE });
  const roles = await readCostVisibility();
  return NextResponse.json({ data: roles.map(({ role, visible, isDefault, version, updatedAt }) => ({ role, visible, isDefault, version, updatedAt })) }, { headers: NO_STORE });
}

async function handlePUT(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can change settings." }, { status: 403, headers: NO_STORE });
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || !isCostRole(raw.role)) return NextResponse.json({ message: "Unknown role." }, { status: 400, headers: NO_STORE });
  const body = validateSettingChangeBody(raw);
  if (!body.ok) return NextResponse.json({ message: body.message }, { status: 400, headers: NO_STORE });
  const result = await changeCostVisibility({ role: raw.role, value: body.value, expectedValue: body.expectedValue, reason: body.reason, session: auth.session });
  if (result.status !== 200) return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE });
  return NextResponse.json({ data: { role: raw.role, visible: result.visible, changed: result.changed, version: result.version } }, { headers: NO_STORE });
}

export const GET = withCompanyRequest(handleGET);
export const PUT = withCompanyRequest(handlePUT);
