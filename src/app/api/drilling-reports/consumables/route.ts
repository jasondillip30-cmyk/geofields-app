import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { isUserAssignedToProject } from "@/lib/auth/field-project-assignment";
import { canAccess } from "@/lib/auth/permissions";
import { omitMoneyWithoutFinanceView } from "@/lib/cost-visibility-pages";
import { buildProjectConsumablesPool } from "@/lib/project-consumables-pool";
import { withCompanyRequest } from "@/lib/db/company-context";

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "drilling:view");
  if (!auth.ok) {
    return auth.response;
  }

  const projectId = (request.nextUrl.searchParams.get("projectId") || "").trim();
  const excludeDrillReportId = (request.nextUrl.searchParams.get("excludeDrillReportId") || "").trim() || null;
  if (!projectId) {
    return NextResponse.json({ message: "Project is required." }, { status: 400 });
  }

  const includeZeroAvailable = request.nextUrl.searchParams.get("includeZeroAvailable") === "1";
  const includeCatalog = request.nextUrl.searchParams.get("includeCatalog") === "1";
  const { role, userId } = auth.session;
  if (
    includeCatalog &&
    !canAccess(role, "inventory:view") &&
    (role !== "FIELD" || !(await isUserAssignedToProject(userId, projectId)))
  ) {
    return NextResponse.json(
      { message: "You can only request stock for a project you are assigned to." },
      { status: 403 }
    );
  }

  const rows = await buildProjectConsumablesPool({
    projectId,
    includeZeroAvailable,
    includeCatalog,
    excludeDrillReportId
  });

  return NextResponse.json(omitMoneyWithoutFinanceView({ data: rows }, role)); // sweep L5: unitCost
}

export const GET = withCompanyRequest(handleGET);
