// Shared shape of GET /api/workflow-capabilities. Booleans only; no setting keys, reasons or history.
export interface WorkflowCapabilities {
  canDecideDrillingReports: boolean;
  canApproveOwnDrillingReport: boolean;
  canApproveOwnRestock: boolean;
  canApproveOwnStockUse: boolean;
  canDecideOfficeStockUse: boolean;
}
