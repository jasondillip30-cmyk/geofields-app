import { NextResponse, type NextRequest } from "next/server";

import { isAppSettingKey } from "@/lib/app-settings/registry";
import { changeAppSetting, validateSettingChangeBody } from "@/lib/app-settings/write";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

// GF-6: change one workflow switch. Admin only; a reason is always required; audited.
async function handlePUT(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;
  // Explicit second check: the role read from the database must be ADMIN.
  if (auth.session.role !== "ADMIN") {
    return NextResponse.json({ message: "Only an Admin can change settings." }, { status: 403 });
  }

  const { key } = await params;
  if (!isAppSettingKey(key)) {
    return NextResponse.json({ message: "Unknown setting." }, { status: 400, headers: NO_STORE });
  }
  const body = validateSettingChangeBody(await request.json().catch(() => null));
  if (!body.ok) {
    return NextResponse.json({ message: body.message }, { status: 400, headers: NO_STORE });
  }

  const result = await changeAppSetting({ key, ...body, session: auth.session });
  if (result.status !== 200) {
    return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE });
  }
  return NextResponse.json(
    { data: { key, value: result.value, changed: result.changed, version: result.version } },
    { headers: NO_STORE }
  );
}

export const PUT = withCompanyRequest(handlePUT);
