import { NextResponse, type NextRequest } from "next/server";

import { getWorkflowSettings, WorkflowSettingsUnavailableError } from "@/lib/app-settings/read";
import { requireActiveApiSession } from "@/lib/auth/api-guard";
import { canManageDrillingApprovalActions, canManageInventoryApprovalActions } from "@/lib/auth/approval-policy";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GF-6 spec 5.3: UI hints only, for the signed-in user. Never returns setting keys, reasons or
// history. The server still enforces every rule on each action.
async function handleGET(request: NextRequest) {
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth.response;

  let settings;
  try {
    settings = await getWorkflowSettings();
  } catch (error) {
    if (!(error instanceof WorkflowSettingsUnavailableError)) throw error;
    return NextResponse.json({ message: "Capabilities could not be checked." }, { status: 503 });
  }
  const role = auth.session.role;
  const decidesDrilling = canManageDrillingApprovalActions(role) && (role !== "OFFICE" || settings["drilling.office_can_decide"]);
  const canApproveOwnDrillingReport =
    decidesDrilling &&
    (role === "OFFICE" ? settings["drilling.office_can_approve_own"] : settings["drilling.manager_admin_can_approve_own"]);
  const officeApprovesStock = canManageInventoryApprovalActions(role);

  return NextResponse.json(
    {
      data: {
        canDecideDrillingReports: decidesDrilling,
        canApproveOwnDrillingReport,
        canApproveOwnRestock: role === "MANAGER" && settings["workshop.manager_can_approve_own_restock"],
        canApproveOwnStockUse: officeApprovesStock && settings["stock.office_can_approve_own_usage"],
        canDecideOfficeStockUse:
          officeApprovesStock || (role === "MANAGER" && !settings["stock.office_can_approve_own_usage"])
      }
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export const GET = withCompanyRequest(handleGET);
