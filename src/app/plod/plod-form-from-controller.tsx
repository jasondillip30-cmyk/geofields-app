"use client";

import { DrillingReportEntryFormCard } from "@/app/drilling-reports/drilling-report-entry-form-card";
import type { PlodEntryController } from "@/app/plod/use-plod-entry-controller";

/** The plod form (DrillingReportEntryFormCard, create mode, one project) wired to the shared create-plod controller. */
export function PlodFormFromController({ plod, reportsHref }: { plod: PlodEntryController; reportsHref: string }) {
  return (
    <DrillingReportEntryFormCard
      isFormOpen
      spendingReportsHref={reportsHref}
      saveReport={plod.saveReport}
      formMode="create"
      form={plod.form}
      setForm={plod.setForm}
      formSaving={plod.formSaving}
      formError={plod.formError}
      isSingleProjectScope
      formProject={plod.formProject}
      projects={plod.projects}
      reportableProjects={plod.reportableProjects}
      formProjectRigsLabel={plod.formProjectRigsLabel}
      formProjectRigOptions={plod.formProjectRigOptions}
      formProjectHoleProgress={plod.formProjectHoleProgress}
      holeProgressLoading={plod.holeProgressLoading}
      selectedHoleProgress={plod.selectedHoleProgress}
      nextHoleNumberSuggestion={plod.nextHoleNumberSuggestion}
      derivedFromMeter={plod.derivedFromMeter}
      derivedToMeter={plod.derivedToMeter}
      stageContextText={plod.stageContextText}
      estimatedDailyBillable={plod.estimatedDailyBillable}
      guidedBillableInputs={plod.guidedBillableInputs}
      guidedBillableLinesResult={plod.guidedBillableLinesResult}
      stagedCoverageWarning={plod.stagedCoverageWarning}
      requiresContinuityOverride={plod.requiresContinuityOverride}
      setRequiresContinuityOverride={plod.setRequiresContinuityOverride}
      formConsumablesLoading={plod.formConsumablesLoading}
      formConsumablesPool={plod.formConsumablesPool}
      consumableSearch={plod.consumableSearch}
      setConsumableSearch={plod.setConsumableSearch}
      filteredConsumableSearchResults={plod.filteredConsumableSearchResults}
      pendingConsumable={plod.pendingConsumable}
      pendingConsumableQuantity={plod.pendingConsumableQuantity}
      setPendingConsumableQuantity={plod.setPendingConsumableQuantity}
      setPendingConsumableItemId={plod.setPendingConsumableItemId}
      addPendingConsumableToStaged={plod.addPendingConsumableToStaged}
      stagedConsumables={plod.stagedConsumables}
      setStagedConsumables={plod.setStagedConsumables}
      consumablesPoolByItemId={plod.consumablesPoolByItemId}
      onProjectChange={plod.handleFormProjectChange}
    />
  );
}
