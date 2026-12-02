// GF-6 Admin Settings registry: the only list of valid workflow switches.
// Defaults follow DECISIONS.md (2026-12-01). With every switch at its default the app behaves
// exactly as fix/gf3-gf1-approved-fixes. Stored rows are overrides only.

export const APP_SETTING_KEYS = [
  "drilling.office_can_decide",
  "drilling.office_can_approve_own",
  "drilling.manager_admin_can_approve_own",
  "workshop.manager_can_approve_own_restock",
  "stock.office_can_approve_own_usage"
] as const;

export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];
export type WorkflowSettings = Record<AppSettingKey, boolean>;

export interface AppSettingDefinition {
  key: AppSettingKey;
  code: string;
  type: "boolean";
  group: "Drilling reports" | "Workshop buying" | "Stock use";
  label: string;
  help: string;
  defaultValue: boolean;
  stricterValue: boolean;
  affectedRoles: string[];
  warnOn: string;
  warnOff: string;
  unchanged: string;
}

export const APP_SETTINGS: readonly AppSettingDefinition[] = [
  {
    key: "drilling.office_can_decide",
    code: "S1",
    type: "boolean",
    group: "Drilling reports",
    label: "Office can approve or reject drilling reports",
    help: "Managers and Admins can always decide reports. Field crew never can.",
    defaultValue: true,
    stricterValue: false,
    affectedRoles: ["OFFICE"],
    warnOn: "Office will be able to approve or reject drilling reports. Approved reports count as earned revenue. Field crew still cannot approve.",
    warnOff: "Office will no longer approve or reject drilling reports. A Manager or Admin must decide them.",
    unchanged: "Reports already approved or rejected stay as they are."
  },
  {
    key: "drilling.office_can_approve_own",
    code: "S2",
    type: "boolean",
    group: "Drilling reports",
    label: "Office can approve a drilling report they submitted themselves",
    help: "Only applies while Office can approve drilling reports.",
    defaultValue: true,
    stricterValue: false,
    affectedRoles: ["OFFICE"],
    warnOn: "Office will be able to approve reports they submitted themselves. Nobody else would check that report before it counts as revenue.",
    warnOff: "A different person (another Office user, a Manager or an Admin) must approve a report an Office user submitted.",
    unchanged: "Rejecting a report is not affected. Past approvals stay as they are."
  },
  {
    key: "drilling.manager_admin_can_approve_own",
    code: "S3",
    type: "boolean",
    group: "Drilling reports",
    label: "Managers and Admins can approve a drilling report they wrote themselves",
    help: "When off, a different approver is needed for their own reports.",
    defaultValue: true,
    stricterValue: false,
    affectedRoles: ["MANAGER", "ADMIN"],
    warnOn: "Managers and Admins will be able to approve reports they wrote themselves. Nobody else would check that report before it counts as revenue.",
    warnOff: "A different person must approve a report a Manager or Admin wrote.",
    unchanged: "Rejecting a report is not affected. Past approvals stay as they are."
  },
  {
    key: "workshop.manager_can_approve_own_restock",
    code: "S4",
    type: "boolean",
    group: "Workshop buying",
    label: "A Manager can approve their own workshop restock request",
    help: "When off, a different Manager must approve it.",
    defaultValue: false,
    stricterValue: false,
    affectedRoles: ["MANAGER"],
    warnOn: "A Manager will be able to approve their own workshop restock request. Admin still cannot, and Office requests still need a Manager.",
    warnOff: "A Manager's own restock request will need a second Manager again.",
    unchanged: "Requests already approved stay approved. Admin still cannot approve restock requests."
  },
  {
    key: "stock.office_can_approve_own_usage",
    code: "S5",
    type: "boolean",
    group: "Stock use",
    label: "Office can approve a stock-use request they created themselves",
    help: "When off, another Office user or a Manager approves Office's own requests.",
    defaultValue: true,
    stricterValue: false,
    affectedRoles: ["OFFICE", "MANAGER"],
    warnOn: "Office will be able to approve stock use they created themselves. Field staff still cannot approve anything.",
    warnOff: "Office's own stock-use requests will need another Office user or a Manager to approve them.",
    unchanged: "Stock already issued stays issued. Field staff still cannot approve stock use."
  }
];

export const DEFAULT_WORKFLOW_SETTINGS: WorkflowSettings = Object.fromEntries(
  APP_SETTINGS.map((entry) => [entry.key, entry.defaultValue])
) as WorkflowSettings;

export function getSettingDefinition(key: string): AppSettingDefinition | null {
  return APP_SETTINGS.find((entry) => entry.key === key) ?? null;
}

export function isAppSettingKey(key: string): key is AppSettingKey {
  return (APP_SETTING_KEYS as readonly string[]).includes(key);
}
