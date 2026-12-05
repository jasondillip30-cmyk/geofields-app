import { assertLocalDb } from "./lib/assert-local-db";
import { PrismaClient } from "@prisma/client";
import { purgeDanglingSmokeArtifacts } from "./smoke-isolation";
import { requireQaEnv } from "./lib/qa-credentials";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

assertLocalDb();
const prisma = new PrismaClient();

const SESSION_COOKIE_NAME = "gf_session";
const DEFAULT_BASE_URL = "http://127.0.0.1:3000";

interface CreatedState {
  drillReportId: string | null;
  expenseId: string | null;
  usageRejectId: string | null;
  usageApproveId: string | null;
  usageApproveMovementId: string | null;
  receiptSubmissionId: string | null;
  receiptExpenseId: string | null;
  requisitionId: string | null;
  receiptMovementIds: string[];
  inventoryItemId: string | null;
  inventoryItemOriginalStock: number | null;
  inventoryItemOriginalUnitCost: number | null;
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Smoke workflow script must not run in production mode.");
  }

  const baseUrl = (process.env.SMOKE_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
  const adminEmail = process.env.SMOKE_ADMIN_EMAIL || "admin@geofields.co.tz";
  const adminPassword = requireQaEnv("SMOKE_ADMIN_PASSWORD");
  const mechanicEmail = process.env.SMOKE_MECHANIC_EMAIL || "mechanic@geofields.co.tz";
  const mechanicPassword = requireQaEnv("SMOKE_MECHANIC_PASSWORD");
  const runToken = `smoke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const created: CreatedState = {
    drillReportId: null,
    expenseId: null,
    usageRejectId: null,
    usageApproveId: null,
    usageApproveMovementId: null,
    receiptSubmissionId: null,
    receiptExpenseId: null,
    requisitionId: null,
    receiptMovementIds: [],
    inventoryItemId: null,
    inventoryItemOriginalStock: null,
    inventoryItemOriginalUnitCost: null
  };

  try {
    await purgeDanglingSmokeArtifacts(prisma);
    await ensureServerReachable(baseUrl);

    const adminCookie = await loginAndGetCookie(baseUrl, adminEmail, adminPassword);
    const officeCookie = await loginAndGetCookie(
      baseUrl,
      process.env.SMOKE_OFFICE_EMAIL || "office@geofields.co.tz",
      requireQaEnv("SMOKE_OFFICE_PASSWORD")
    );
    const mechanicCookie = await loginAndGetCookie(baseUrl, mechanicEmail, mechanicPassword);
    const managerCookie = await loginAndGetCookie(
      baseUrl,
      process.env.SMOKE_MANAGER_EMAIL || "manager@geofields.co.tz",
      requireQaEnv("SMOKE_MANAGER_PASSWORD")
    );

    const [adminUser, mechanicUser, client, project, rig, inventoryItem, supplier] = await Promise.all([
      prisma.user.findUnique({ where: { companyId_email: { companyId: "cmp_geofields", email: adminEmail.toLowerCase() } }, select: { id: true, role: true } }),
      prisma.user.findUnique({ where: { companyId_email: { companyId: "cmp_geofields", email: mechanicEmail.toLowerCase() } }, select: { id: true, role: true } }),
      prisma.client.findFirst({ select: { id: true } }),
      prisma.project.findFirst({ select: { id: true, clientId: true, assignedRigId: true } }),
      prisma.rig.findFirst({ select: { id: true, rigCode: true } }),
      prisma.inventoryItem.findFirst({
        where: { quantityInStock: { gte: 5 } },
        select: { id: true, quantityInStock: true, locationId: true, unitCost: true }
      }),
      prisma.inventorySupplier.findFirst({ select: { id: true, name: true } })
    ]);

    if (!adminUser || !mechanicUser || !client || !project || !rig || !inventoryItem) {
      throw new Error("Smoke prerequisites missing. Seed baseline data first (users/client/project/rig/inventory).");
    }

    created.inventoryItemId = inventoryItem.id;
    created.inventoryItemOriginalStock = inventoryItem.quantityInStock;
    created.inventoryItemOriginalUnitCost = inventoryItem.unitCost;

    const drillReport = await prisma.drillReport.create({
      data: {
        companyId: "cmp_geofields",
        date: new Date(),
        clientId: project.clientId || client.id,
        projectId: project.id,
        rigId: rig.id,
        submittedById: mechanicUser.id,
        submittedAt: new Date(),
        approvalStatus: "SUBMITTED",
        holeNumber: `${runToken}-hole`,
        areaLocation: "Smoke Test Area",
        fromMeter: 0,
        toMeter: 10,
        totalMetersDrilled: 10,
        workHours: 1,
        rigMoves: 0,
        standbyHours: 0,
        delayHours: 0,
        comments: `smoke test ${runToken}`,
        operatorCrew: "Smoke Crew",
        billableAmount: 1000
      },
      select: { id: true }
    });
    created.drillReportId = drillReport.id;

    const drillApproval = await postJson(baseUrl, `/api/drilling-reports/${drillReport.id}/status`, adminCookie, {
      action: "approve"
    });
    assert(drillApproval.ok, `Drilling approval failed (${drillApproval.status}): ${drillApproval.text}`);
    assert(drillApproval.json?.data?.approvalStatus === "APPROVED", "Drilling report did not move to APPROVED.");

    const expense = await prisma.expense.create({
      data: {
        companyId: "cmp_geofields",
        date: new Date(),
        amount: 2500,
        category: "MISC",
        subcategory: "SMOKE_TEST",
        entrySource: "MANUAL",
        vendor: "Smoke Vendor",
        notes: `smoke test ${runToken}`,
        enteredByUserId: mechanicUser.id,
        approvalStatus: "SUBMITTED",
        submittedAt: new Date(),
        clientId: client.id,
        projectId: project.id,
        rigId: rig.id
      },
      select: { id: true }
    });
    created.expenseId = expense.id;

    const expenseApproval = await postJson(baseUrl, `/api/expenses/${expense.id}/status`, adminCookie, {
      action: "approve"
    });
    assert(expenseApproval.ok, `Expense approval failed (${expenseApproval.status}): ${expenseApproval.text}`);
    assert(expenseApproval.json?.data?.approvalStatus === "APPROVED", "Expense did not move to APPROVED.");

    const usageReject = await prisma.inventoryUsageRequest.create({
      data: {
        companyId: "cmp_geofields",
        itemId: inventoryItem.id,
        quantity: 1,
        reason: `smoke reject ${runToken}`,
        projectId: project.id,
        rigId: rig.id,
        locationId: inventoryItem.locationId,
        requestedById: mechanicUser.id,
        status: "SUBMITTED"
      },
      select: { id: true }
    });
    created.usageRejectId = usageReject.id;

    const rejectResult = await postJson(
      baseUrl,
      `/api/inventory/usage-requests/${usageReject.id}/status`,
      officeCookie,
      { action: "reject", note: "Smoke test rejection" }
    );
    assert(rejectResult.ok, `Inventory usage reject failed (${rejectResult.status}): ${rejectResult.text}`);
    const usageRejectRow = await prisma.inventoryUsageRequest.findUnique({
      where: { id: usageReject.id },
      select: { status: true, approvedMovementId: true }
    });
    assert(usageRejectRow?.status === "REJECTED", "Rejected usage request did not remain in REJECTED state.");
    assert(!usageRejectRow?.approvedMovementId, "Rejected usage request should not create stock movement.");

    const usageApprove = await prisma.inventoryUsageRequest.create({
      data: {
        companyId: "cmp_geofields",
        itemId: inventoryItem.id,
        quantity: 1,
        reason: `smoke approve ${runToken}`,
        projectId: project.id,
        rigId: rig.id,
        locationId: inventoryItem.locationId,
        requestedById: mechanicUser.id,
        status: "SUBMITTED"
      },
      select: { id: true }
    });
    created.usageApproveId = usageApprove.id;

    const approveResult = await postJson(
      baseUrl,
      `/api/inventory/usage-requests/${usageApprove.id}/status`,
      officeCookie,
      { action: "approve", note: "Smoke test approval" }
    );
    assert(approveResult.ok, `Inventory usage approve failed (${approveResult.status}): ${approveResult.text}`);
    created.usageApproveMovementId =
      typeof approveResult.json?.movementId === "string" ? approveResult.json.movementId : null;
    assert(Boolean(created.usageApproveMovementId), "Approved usage request did not return movementId.");

    const usageApproveRow = await prisma.inventoryUsageRequest.findUnique({
      where: { id: usageApprove.id },
      select: { status: true, approvedMovementId: true }
    });
    assert(usageApproveRow?.status === "APPROVED", "Approved usage request did not move to APPROVED.");
    assert(Boolean(usageApproveRow?.approvedMovementId), "Approved usage request missing approvedMovementId.");

    const itemAfterApproval = await prisma.inventoryItem.findUnique({
      where: { id: inventoryItem.id },
      select: { quantityInStock: true }
    });
    assert(
      typeof itemAfterApproval?.quantityInStock === "number" &&
        itemAfterApproval.quantityInStock === inventoryItem.quantityInStock - 1,
      "Inventory stock was not decremented correctly for approved usage request."
    );

    const approveAgainResult = await postJson(
      baseUrl,
      `/api/inventory/usage-requests/${usageApprove.id}/status`,
      officeCookie,
      { action: "approve", note: "Smoke test duplicate approval" }
    );
    assert(
      approveAgainResult.status === 409,
      `Duplicate usage approval should return 409, got ${approveAgainResult.status}: ${approveAgainResult.text}`
    );

    const [usageAfterDuplicateApprove, itemAfterDuplicateApprove] = await Promise.all([
      prisma.inventoryUsageRequest.findUnique({
        where: { id: usageApprove.id },
        select: { status: true, approvedMovementId: true }
      }),
      prisma.inventoryItem.findUnique({
        where: { id: inventoryItem.id },
        select: { quantityInStock: true }
      })
    ]);
    assert(
      usageAfterDuplicateApprove?.status === "APPROVED" &&
        usageAfterDuplicateApprove.approvedMovementId === usageApproveRow?.approvedMovementId,
      "Duplicate usage approval changed approval linkage unexpectedly."
    );
    assert(
      typeof itemAfterDuplicateApprove?.quantityInStock === "number" &&
        itemAfterDuplicateApprove.quantityInStock === itemAfterApproval.quantityInStock,
      "Duplicate usage approval should not decrement stock a second time."
    );

    // A4: a receipt continues a Manager-approved purchase requisition.
    const requisitionResult = await postJson(baseUrl, "/api/requisitions", adminCookie, {
      type: "INVENTORY_STOCK_UP",
      category: "Materials",
      notes: `${runToken}-requisition`,
      lineItems: [{ description: `${runToken} smoke receipt`, quantity: 1, estimatedUnitCost: 1450 }]
    });
    assert(requisitionResult.ok, `Requisition create failed (${requisitionResult.status}): ${requisitionResult.text}`);
    const requisitionId = requisitionResult.json?.data?.id;
    assert(typeof requisitionId === "string" && requisitionId.length > 0, "Requisition id missing.");
    created.requisitionId = requisitionId;
    const requisitionApproval = await postJson(baseUrl, `/api/requisitions/${requisitionId}/status`, managerCookie, {
      action: "approve"
    });
    assert(requisitionApproval.ok, `Requisition approve failed (${requisitionApproval.status}): ${requisitionApproval.text}`);
    const missingRequisitionResult = await postJson(baseUrl, "/api/inventory/receipt-intake/commit", adminCookie, {
      receiptType: "EXPENSE_ONLY",
      receiptPurpose: "BUSINESS_EXPENSE_ONLY",
      createExpense: true,
      receipt: { currency: "USD", total: 1, receiptNumber: `${runToken}-no-requisition` },
      lines: []
    });
    assert(
      missingRequisitionResult.status === 400,
      `Receipt without a requisition should return 400, got ${missingRequisitionResult.status}: ${missingRequisitionResult.text}`
    );

    // A4: an expense-only receipt has no requisition to continue, so the smoke receipt is a stock
    // receipt for the stock-up requisition (one unit of the smoke item, restored in cleanup).
    const receiptPayload = {
      requisitionId,
      receiptType: "INVENTORY_PURCHASE",
      receiptPurpose: "INVENTORY_PURCHASE",
      workflowType: "STOCK_PURCHASE",
      createExpense: false,
      receipt: {
        supplierId: supplier?.id || null,
        supplierName: supplier?.name || "Smoke Supplier",
        receiptNumber: `${runToken}-receipt`,
        receiptDate: new Date().toISOString().slice(0, 10),
        currency: "USD",
        total: 1450
      },
      linkContext: {
        locationToId: inventoryItem.locationId || null
      },
      lines: [
        {
          description: `${runToken} smoke receipt`,
          mode: "MATCH",
          selectedItemId: inventoryItem.id,
          quantity: 1,
          unitPrice: 1450
        }
      ]
    };

    const submissionResult = await postJson(
      baseUrl,
      "/api/inventory/receipt-intake/commit",
      mechanicCookie,
      receiptPayload
    );
    assert(submissionResult.ok, `Receipt submission failed (${submissionResult.status}): ${submissionResult.text}`);
    assert(
      submissionResult.json?.data?.submissionStatus === "PENDING_REVIEW",
      "Receipt submission did not land in PENDING_REVIEW."
    );

    const submissionId = submissionResult.json?.data?.submissionId;
    assert(typeof submissionId === "string" && submissionId.length > 0, "Receipt submissionId missing.");
    created.receiptSubmissionId = submissionId;

    const finalizeResult = await postJson(
      baseUrl,
      "/api/inventory/receipt-intake/commit",
      adminCookie,
      {
        ...receiptPayload,
        submissionId
      }
    );
    assert(finalizeResult.ok, `Receipt finalization failed (${finalizeResult.status}): ${finalizeResult.text}`);
    assert(
      finalizeResult.json?.data?.submissionStatus === "FINALIZED",
      "Receipt finalization did not set FINALIZED submission status."
    );
    for (const movement of finalizeResult.json?.data?.createdMovements || []) {
      if (typeof movement?.id === "string") created.receiptMovementIds.push(movement.id);
    }

    const submissionDetails = await getJson(
      baseUrl,
      `/api/inventory/receipt-intake/submissions/${submissionId}`,
      adminCookie
    );
    assert(submissionDetails.ok, `Receipt submission detail fetch failed (${submissionDetails.status}): ${submissionDetails.text}`);
    assert(submissionDetails.json?.data?.status === "APPROVED", "Finalized receipt submission did not move to APPROVED.");

    const resolvedExpenseId = submissionDetails.json?.data?.resolution?.expenseId;
    if (typeof resolvedExpenseId === "string" && resolvedExpenseId.length > 0) {
      created.receiptExpenseId = resolvedExpenseId;
    }

    const receiptExpenseCountBeforeRetry = await prisma.expense.count({
      where: { receiptNumber: `${runToken}-receipt` }
    });
    const finalizeRetryResult = await postJson(
      baseUrl,
      "/api/inventory/receipt-intake/commit",
      adminCookie,
      {
        ...receiptPayload,
        submissionId
      }
    );
    assert(
      finalizeRetryResult.status === 409,
      `Duplicate receipt finalize should return 409, got ${finalizeRetryResult.status}: ${finalizeRetryResult.text}`
    );
    const receiptExpenseCountAfterRetry = await prisma.expense.count({
      where: { receiptNumber: `${runToken}-receipt` }
    });
    assert(
      receiptExpenseCountAfterRetry === receiptExpenseCountBeforeRetry,
      "Duplicate receipt finalize should not create an additional expense record."
    );

    console.info("✅ Critical workflow smoke checks passed.");
    console.info(
      [
        "• drilling approval",
        "• expense approval",
        "• inventory usage reject",
        "• inventory usage approve",
        "• receipt submission + finalization",
        "• duplicate approval/finalize conflict handling"
      ].join("\n")
    );
  } finally {
    await cleanup(created);
    await prisma.$disconnect();
  }
}

async function ensureServerReachable(baseUrl: string) {
  try {
    const response = await fetch(`${baseUrl}/api/auth/session`, { method: "GET" });
    if (response.status >= 500) {
      throw new Error(`Server responded with ${response.status}`);
    }

    await assertCanonicalAuthPathRedirect({
      baseUrl,
      rawPath: "/login.",
      expectedPath: "/login",
      expectedSearch: "next=%2Fprojects"
    });
    await assertCanonicalAuthPathRedirect({
      baseUrl,
      rawPath: "/unauthorized.",
      expectedPath: "/unauthorized",
      expectedSearch: "reason=smoke"
    });
  } catch (error) {
    throw new Error(
      `Smoke tests need a running app server at ${baseUrl}. Start it first (for example: npm run dev). (${formatError(error)})`
    );
  }
}

async function assertCanonicalAuthPathRedirect({
  baseUrl,
  rawPath,
  expectedPath,
  expectedSearch
}: {
  baseUrl: string;
  rawPath: string;
  expectedPath: string;
  expectedSearch: string;
}) {
  const response = await fetch(`${baseUrl}${rawPath}?${expectedSearch}`, {
    method: "GET",
    redirect: "manual"
  });
  assert(
    response.status === 307 || response.status === 308,
    `Expected canonical redirect for ${rawPath}, got ${response.status}.`
  );
  const location = response.headers.get("location");
  assert(Boolean(location), `Canonical redirect for ${rawPath} did not include location header.`);

  const normalized = new URL(location || "", baseUrl);
  assert(
    normalized.pathname === expectedPath,
    `Expected ${rawPath} to redirect to ${expectedPath}, got ${normalized.pathname}.`
  );
  assert(
    normalized.search === `?${expectedSearch}`,
    `Expected ${rawPath} redirect query to remain ${expectedSearch}, got ${normalized.search}.`
  );
}

async function loginAndGetCookie(baseUrl: string, email: string, password: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  const text = await response.text();
  const json = safeParseJson(text);
  if (!response.ok) {
    throw new Error(`Login failed for ${email} (${response.status}): ${json?.message || text}`);
  }
  const setCookie = response.headers.get("set-cookie") || "";
  const cookieMatch = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=[^;]+`));
  if (!cookieMatch) {
    throw new Error(`Login succeeded for ${email} but session cookie was not returned.`);
  }
  return cookieMatch[0];
}

async function postJson(baseUrl: string, path: string, cookie: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie
    },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    text,
    json: safeParseJson(text)
  };
}

async function getJson(baseUrl: string, path: string, cookie: string) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "GET",
    headers: {
      Cookie: cookie
    }
  });
  const text = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    text,
    json: safeParseJson(text)
  };
}

async function cleanup(created: CreatedState) {
  if (created.receiptMovementIds.length) {
    await prisma.inventoryMovement
      .deleteMany({ where: { id: { in: created.receiptMovementIds } } })
      .catch(() => null);
  }

  if (created.requisitionId) {
    await prisma.summaryReport
      .delete({
        where: { id: created.requisitionId }
      })
      .catch(() => null);
  }

  if (created.receiptSubmissionId) {
    await prisma.summaryReport
      .delete({
        where: { id: created.receiptSubmissionId }
      })
      .catch(() => null);
  }

  if (created.receiptExpenseId) {
    await prisma.expense
      .delete({
        where: { id: created.receiptExpenseId }
      })
      .catch(() => null);
  }

  if (created.usageApproveMovementId) {
    await prisma.inventoryMovement
      .delete({
        where: { id: created.usageApproveMovementId }
      })
      .catch(() => null);
  }

  if (created.usageRejectId) {
    await prisma.inventoryUsageRequest
      .delete({
        where: { id: created.usageRejectId }
      })
      .catch(() => null);
  }

  if (created.usageApproveId) {
    await prisma.inventoryUsageRequest
      .delete({
        where: { id: created.usageApproveId }
      })
      .catch(() => null);
  }

  if (created.expenseId) {
    await prisma.expense
      .delete({
        where: { id: created.expenseId }
      })
      .catch(() => null);
  }

  if (created.drillReportId) {
    await prisma.drillReport
      .delete({
        where: { id: created.drillReportId }
      })
      .catch(() => null);
  }

  if (created.inventoryItemId && typeof created.inventoryItemOriginalStock === "number") {
    await prisma.inventoryItem
      .update({
        where: { id: created.inventoryItemId },
        data: {
          quantityInStock: created.inventoryItemOriginalStock,
          ...(typeof created.inventoryItemOriginalUnitCost === "number" ? { unitCost: created.inventoryItemOriginalUnitCost } : {})
        }
      })
      .catch(() => null);
  }
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function safeParseJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function formatError(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

runAsCompany(SINGLE_COMPANY_ID, main).catch(async (error) => {
  console.error("❌ Critical workflow smoke checks failed.");
  console.error(formatError(error));
  await prisma.$disconnect();
  process.exit(1);
});
