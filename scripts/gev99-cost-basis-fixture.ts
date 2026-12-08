import {
  classifyApprovedSpendRows,
  type ApprovedExpenseRowInput,
  type ApprovedMovementRowInput
} from "../src/lib/approved-spend-classification";
import type { ProjectRigNames } from "../src/lib/project-rig-cost-basis";

const bravo = { projectId: "prj-bravo", rigId: "rig-2" };
const alpha = { projectId: "prj-alpha", rigId: "rig-1" };
const foxtrot = { projectId: "prj-foxtrot", rigId: "rig-5" };
const unassigned = { projectId: null, rigId: null };
type Links = Pick<ApprovedExpenseRowInput, "projectId" | "rigId">;

const expense = (id: string, amount: number, links: Links): ApprovedExpenseRowInput => ({
  id,
  amount,
  date: "2026-11-30T00:00:00.000Z",
  category: "Fuel",
  subcategory: null,
  entrySource: "MANUAL",
  notes: null,
  ...links
});

const movement = (
  expenseId: string,
  movementType: "IN" | "OUT",
  links: Links,
  maintenanceRequestId: string | null = null
): ApprovedMovementRowInput => ({
  id: `${expenseId}-${movementType}`,
  expenseId,
  movementType,
  ...links,
  maintenanceRequestId,
  breakdownReportId: null
});

export function buildGev99Fixture() {
  const names: ProjectRigNames = {
    projects: new Map([
      ["prj-bravo", "Bravo East Extension"],
      ["prj-alpha", "Alpha Pit"],
      ["prj-foxtrot", "Foxtrot"]
    ]),
    rigs: new Map([
      ["rig-1", "GF-RIG-001"],
      ["rig-2", "GF-RIG-002"],
      ["rig-5", "GF-RIG-005"]
    ])
  };

  const expenses = [
    expense("own-bravo", 1000, bravo),
    expense("link-only-out", 400, unassigned),
    expense("link-only-req", 300, unassigned),
    expense("in-bravo", 250, bravo),
    expense("mixed-alpha", 600, alpha),
    expense("in-foxtrot", 1000, foxtrot),
    expense("plain-unassigned", 80, unassigned),
    expense("in-unassigned", 500, unassigned)
  ];
  const classifiedRows = classifyApprovedSpendRows({
    expenses,
    movements: [
      movement("link-only-out", "OUT", bravo),
      movement("in-bravo", "IN", bravo, "mr-bravo"),
      movement("mixed-alpha", "IN", alpha, "mr-alpha"),
      movement("mixed-alpha", "OUT", alpha, "mr-alpha"),
      movement("in-foxtrot", "IN", foxtrot),
      movement("in-unassigned", "IN", unassigned)
    ],
    requisitionContexts: [
      {
        expenseId: "link-only-req",
        requisitionCode: "REQ-ALPHA",
        type: "LIVE_PROJECT_PURCHASE",
        liveProjectSpendType: "NORMAL_EXPENSE",
        ...alpha,
        maintenanceRequestId: null,
        breakdownReportId: null
      }
    ],
    maintenanceContexts: [
      { id: "mr-bravo", breakdownReportId: null },
      { id: "mr-alpha", breakdownReportId: null }
    ],
    usageContexts: [],
    receiptContexts: []
  });

  const recognizedExpenses = expenses.map(({ id, amount, projectId, rigId }) => ({
    id,
    amount,
    projectId,
    rigId,
    project: projectId ? { name: names.projects.get(projectId) ?? projectId } : null,
    rig: rigId ? { rigCode: names.rigs.get(rigId) ?? rigId } : null
  }));
  const report = ({ projectId, rigId }: typeof bravo, billableAmount: number) => ({
    projectId,
    rigId,
    billableAmount,
    project: { name: names.projects.get(projectId) ?? projectId },
    rig: { rigCode: names.rigs.get(rigId) ?? rigId }
  });
  const reports = [report(bravo, 5000), report(alpha, 3000), report(foxtrot, 200)];

  const expected = {
    projectCosts: { "prj-bravo": 1400, "prj-alpha": 900, __unassigned_project__: 80, "prj-foxtrot": 0 },
    rigCosts: { "rig-2": 1400, "rig-1": 900, __unassigned_rig__: 80, "rig-5": 0 },
    projectInventoryPurchases: { "prj-bravo": 250, "prj-foxtrot": 1000, __unassigned_project__: 500 },
    rigInventoryParts: { "rig-2": 250, "rig-5": 1000, __unassigned_rig__: 500 },
    includedTotal: 2380,
    excludedTotal: 1750,
    companyTotal: 4130
  };

  return { classifiedRows, recognizedExpenses, reports, names, expected };
}
