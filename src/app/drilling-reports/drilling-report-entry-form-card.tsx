import Link from "next/link";
import { drillingWorkDate } from "@/lib/drilling-shifts";
import type React from "react";

import type {
  GuidedBillableInputsModel,
  GuidedBillableLineBuildResult
} from "@/lib/drilling-report-guided-inputs";
import { DRILL_DELAY_REASON_OPTIONS } from "@/lib/drill-report-delay-reasons";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { ClearIcon } from "@/components/clear/clear-icon";
import { PlodFormError, plainPlodMessage } from "./plod-form-error";
import { canStepDown, canStepUp, stepHoursText, stepMetresText } from "@/lib/plod-stepper";
import { useRole } from "@/components/layout/role-provider";
import { pageMoneyVisible } from "@/lib/cost-visibility-pages";
import { DrillingStockRequestPanel } from "./drilling-stock-request-panel";
import {
  InputField,
  ReadOnlyField,
  formatProjectStatus,
  parseDelayReasonCategoryForForm
} from "./drilling-reports-page-utils";
import type {
  DrillReportFormState,
  HoleProgressSummary,
  ProjectConsumablePoolItem,
  ProjectOption,
  StagedConsumableLine
} from "./drilling-reports-page-types";

type DrillingReportEntryFormCardProps = {
  isFormOpen: boolean;
  spendingReportsHref: string;
  saveReport: (event: React.FormEvent<HTMLFormElement>) => void;
  formMode: "create" | "edit";
  form: DrillReportFormState;
  setForm: React.Dispatch<React.SetStateAction<DrillReportFormState>>;
  formSaving: boolean;
  formError: string | null;
  isSingleProjectScope: boolean;
  formProject: ProjectOption | null;
  projects: ProjectOption[];
  reportableProjects: ProjectOption[];
  formProjectRigsLabel: string;
  formProjectRigOptions: Array<{ id: string; rigCode: string }>;
  formProjectHoleProgress: HoleProgressSummary[];
  holeProgressLoading: boolean;
  selectedHoleProgress: HoleProgressSummary | null;
  nextHoleNumberSuggestion: string;
  derivedFromMeter: number;
  derivedToMeter: number;
  stageContextText: string;
  estimatedDailyBillable: number;
  guidedBillableInputs: GuidedBillableInputsModel;
  guidedBillableLinesResult: GuidedBillableLineBuildResult;
  stagedCoverageWarning: string | null;
  requiresContinuityOverride: boolean;
  setRequiresContinuityOverride: React.Dispatch<React.SetStateAction<boolean>>;
  formConsumablesLoading: boolean;
  formConsumablesPool: ProjectConsumablePoolItem[];
  consumableSearch: string;
  setConsumableSearch: React.Dispatch<React.SetStateAction<string>>;
  filteredConsumableSearchResults: ProjectConsumablePoolItem[];
  pendingConsumable: ProjectConsumablePoolItem | null;
  pendingConsumableQuantity: string;
  setPendingConsumableQuantity: React.Dispatch<React.SetStateAction<string>>;
  setPendingConsumableItemId: React.Dispatch<React.SetStateAction<string>>;
  addPendingConsumableToStaged: () => void;
  stagedConsumables: StagedConsumableLine[];
  setStagedConsumables: React.Dispatch<React.SetStateAction<StagedConsumableLine[]>>;
  consumablesPoolByItemId: Map<string, ProjectConsumablePoolItem>;
  onProjectChange: (projectId: string) => void;
};

export function DrillingReportEntryFormCard({
  isFormOpen,
  spendingReportsHref,
  saveReport,
  formMode,
  form,
  setForm,
  formSaving,
  formError,
  isSingleProjectScope,
  formProject,
  projects,
  reportableProjects,
  formProjectRigsLabel,
  formProjectRigOptions,
  formProjectHoleProgress,
  holeProgressLoading,
  selectedHoleProgress,
  nextHoleNumberSuggestion,
  derivedFromMeter,
  derivedToMeter,
  stageContextText,
  estimatedDailyBillable,
  guidedBillableInputs,
  guidedBillableLinesResult,
  stagedCoverageWarning,
  requiresContinuityOverride,
  setRequiresContinuityOverride,
  formConsumablesLoading,
  formConsumablesPool,
  consumableSearch,
  setConsumableSearch,
  filteredConsumableSearchResults,
  pendingConsumable,
  pendingConsumableQuantity,
  setPendingConsumableQuantity,
  setPendingConsumableItemId,
  addPendingConsumableToStaged,
  stagedConsumables,
  setStagedConsumables,
  consumablesPoolByItemId,
  onProjectChange
}: DrillingReportEntryFormCardProps) {
  const { role, costsVisible } = useRole();
  // Field crews' money stays hidden: the revenue preview shows only to a viewer with finance:view AND costs ON (never a $0 stand-in).
  const moneyVisible = pageMoneyVisible(role, costsVisible === true);
  if (!isFormOpen) {
    return null;
  }


  const holeOptions = [
    ...(formMode === "edit" && form.selectedHoleNumber && !selectedHoleProgress ? [{ value: form.selectedHoleNumber, label: form.selectedHoleNumber }] : []),
    ...formProjectHoleProgress.map((hole) => ({ value: hole.holeNumber, label: hole.holeNumber, hint: `${formatNumber(hole.currentDepth)} m` })),
    { value: NEW_HOLE, label: `Start a new hole (${nextHoleNumberSuggestion})` }
  ];
  const holeValue = form.holeMode === "START_NEW" ? NEW_HOLE : form.selectedHoleNumber;
  const holeDisplay = form.holeMode === "START_NEW" ? nextHoleNumberSuggestion || "New hole" : form.selectedHoleNumber || "Choose";
  const rigDisplay = formProjectRigOptions.find((rig) => rig.id === form.rigId)?.rigCode || formProjectRigOptions[0]?.rigCode || "-";
  const setHours = (key: "workHours" | "delayHours" | "standbyHours") => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  // Redesign A rework: the plod form exactly as the approved mockup draws it (team redesign/round1/after/plod-phone.png and
  // plod-desktop.png; build.py plod_form()). The page or dialog around it draws the back link, "Log today's plod" and the date line.
  const blockedReason = formError
    ? plainPlodMessage(formError, formProject?.status)
    : formProject && formProject.status !== "ACTIVE"
      ? `This project is ${formatProjectStatus(formProject.status)}, so plods can't be added`
      : null;

  return (
    <form onSubmit={saveReport} data-testid="plod-form" className="pb-[140px] lg:pb-0">
      {blockedReason ? <PlodFormError message={blockedReason} saving={formSaving} scroll={false} /> : null}
      <div data-testid="plod-primary">
        <div className="cl-seg mb-3 mt-4 flex w-full" role="radiogroup" aria-label="Shift">
          {(["DAY", "NIGHT"] as const).map((shift) => (
            <button
              key={shift}
              type="button"
              role="radio"
              aria-checked={form.shift === shift}
              onClick={() => setForm((current) => ({ ...current, shift }))}
              className="flex-1 text-center"
              style={{ padding: 10 }}
            >
              {shift === "DAY" ? "Day" : "Night"}
            </button>
          ))}
        </div>

        {!isSingleProjectScope ? (
          <div className="mb-2.5">
            <ClearSelectCard
              label="Project"
              value={form.projectId}
              display={formProject?.name || "Choose"}
              onChange={(value) => {
                setRequiresContinuityOverride(false);
                onProjectChange(value);
              }}
              options={(reportableProjects.length > 0 ? reportableProjects : projects).map((project) => ({
                value: project.id,
                label: `${project.name} (${formatProjectStatus(project.status)})`
              }))}
            />
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-2.5">
          {formProjectRigOptions.length > 0 ? (
            <ClearSelectCard
              label="Rig"
              value={form.rigId}
              display={rigDisplay}
              onChange={(value) => setForm((current) => ({ ...current, rigId: value }))}
              options={formProjectRigOptions.map((rigOption) => ({ value: rigOption.id, label: rigOption.rigCode }))}
            />
          ) : (
            <div className="rounded-[14px] bg-[#fff3dc] px-4 py-3 text-sm text-[#b26a00]">No rig on this project yet. Ask the office to assign one.</div>
          )}
          <ClearSelectCard
            label="Hole"
            value={holeValue}
            display={holeProgressLoading ? "Loading..." : holeDisplay}
            onChange={(value) =>
              setForm((current) =>
                value === NEW_HOLE
                  ? { ...current, holeMode: "START_NEW", holeNumber: nextHoleNumberSuggestion }
                  : { ...current, holeMode: "CONTINUE", selectedHoleNumber: value, holeNumber: value }
              )
            }
            options={holeOptions}
          />
        </div>

        <div className="my-3 rounded-[20px] bg-white p-5 shadow-card">
          <label htmlFor="plod-metres" className="cl-cap block">
            Metres drilled today
          </label>
          <div className="mt-2 flex items-center justify-between">
            <button
              type="button"
              className="cl-round"
              style={{ width: 48, height: 48 }}
              aria-label="One metre less"
              disabled={!canStepDown(form.metersDrilledToday)}
              onClick={() => setForm((current) => ({ ...current, metersDrilledToday: stepMetresText(form.metersDrilledToday, -1) }))}
            >
              <ClearIcon name="minus" />
            </button>
            <div className="cl-num flex items-baseline justify-center text-[56px] font-semibold leading-none tracking-[-0.03em]">
              <input
                id="plod-metres"
                type="number"
                inputMode="decimal"
                step="any"
                min={0}
                value={form.metersDrilledToday}
                onChange={(event) => setForm((current) => ({ ...current, metersDrilledToday: event.target.value }))}
                placeholder="0"
                className="!min-h-0 min-w-11 border-0 !bg-transparent p-0 text-right text-[56px] !shadow-none font-semibold tracking-[-0.03em] outline-none [appearance:textfield] focus:ring-0 [&::-webkit-inner-spin-button]:appearance-none"
                style={{ width: `${Math.max(1, (form.metersDrilledToday || "0").length) * 0.62 + 0.1}em` }}
              />
              <span className="text-2xl font-semibold text-clear-muted">&nbsp;m</span>
            </div>
            <button
              type="button"
              className="cl-round accent"
              style={{ width: 48, height: 48 }}
              aria-label="One metre more"
              onClick={() => setForm((current) => ({ ...current, metersDrilledToday: stepMetresText(form.metersDrilledToday, 1) }))}
            >
              <ClearIcon name="plus" />
            </button>
          </div>
          <p className="cl-sub mt-1.5 text-center" style={{ fontSize: 14 }}>
            Depth {formatNumber(derivedFromMeter)} m → {formatNumber(derivedToMeter)} m
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <ClearHoursCard label="Work hours" value={form.workHours} onChange={setHours("workHours")} />
          <ClearHoursCard label="Delay hours" value={form.delayHours} onChange={setHours("delayHours")} />
          <ClearHoursCard label="Standby hours" value={form.standbyHours} onChange={setHours("standbyHours")} />
          {/* TODO(setup-hours): add a "Setup hours" ClearHoursCard here (the mockup's fourth tile) once setupbill-v2 and plans have both landed (Frankie, 5 Dec 2026: deferred from Redesign A slice 1; setupHours is not in this tree). */}
        </div>

        {Number(form.delayHours || 0) > 0 ? (
          <div className="mt-2.5">
            <ClearSelectCard
              label="Delay reason"
              value={form.delayReasonCategory}
              display={DRILL_DELAY_REASON_OPTIONS.find((option) => option.value === form.delayReasonCategory)?.label || "Choose a reason"}
              onChange={(value) => setForm((current) => ({ ...current, delayReasonCategory: parseDelayReasonCategoryForForm(value) }))}
              options={DRILL_DELAY_REASON_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
              required
            />
          </div>
        ) : null}
      </div>

      <details className="group mt-3 rounded-[14px] bg-white" data-testid="plod-more-details">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3.5 [&::-webkit-details-marker]:hidden">
          <span>
            More details <span className="cl-sub" style={{ fontSize: 14 }}>crew, rig moves, consumables, comments</span>
          </span>
          <ClearIcon name="chev" className="shrink-0 text-[#aaa] transition-transform group-open:rotate-90" />
        </summary>
        <div className="grid gap-3 px-4 pb-4 [&_input:not([type=checkbox])]:min-h-11 [&_select]:min-h-11">
          {formMode === "create" ? (
            <label className="text-sm text-ink-700">
              <span className="mb-1 block">Shift start date</span>
              <input
                type="date"
                max={drillingWorkDate()}
                required
                value={form.date}
                onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring"
              />
              <span className="mt-1 block text-xs text-ink-600">For night shifts, use the date the shift began.</span>
            </label>
          ) : (
            <ReadOnlyField label="Shift start date" value={form.date} />
          )}
          {isSingleProjectScope && formProject ? (
            <ReadOnlyField label="Project" value={`${formProject.name} · ${formProject.client.name || "-"} (${formatProjectStatus(formProject.status)}) · ${formProjectRigsLabel}`} />
          ) : null}
          <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3">
            <p className="text-sm font-semibold text-ink-900">More activity details</p>
            <p className="mt-1 text-xs text-slate-600">
              Enter the daily drilling activity. Depth progression is derived automatically.
            </p>
            <div className="mt-3 grid gap-3 md:grid-cols-2 lg:grid-cols-4">

              <ReadOnlyField label="Previous depth" value={`${formatNumber(derivedFromMeter)}m`} />
              <ReadOnlyField label="New depth" value={`${formatNumber(derivedToMeter)}m`} />
              {stageContextText ? <ReadOnlyField label="Stage guidance" value={stageContextText} /> : null}

              <InputField
                label="Rig moves"
                type="number"
                value={form.rigMoves}
                onChange={(value) => setForm((current) => ({ ...current, rigMoves: value }))}
              />

              <InputField
                label="Lead operator"
                value={form.leadOperatorName}
                onChange={(value) => setForm((current) => ({ ...current, leadOperatorName: value }))}
              />

              <InputField
                label="Assistants"
                type="number"
                value={form.assistantCount}
                onChange={(value) => setForm((current) => ({ ...current, assistantCount: value }))}
              />
            </div>
            {Number(form.delayHours || 0) > 0 ? (
              <label className="mt-3 block text-sm text-ink-700">
                <span className="mb-1 block">Delay note (optional)</span>
                <textarea
                  value={form.delayReasonNote}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      delayReasonNote: event.target.value
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none ring-brand-300 focus:ring"
                  rows={2}
                />
              </label>
            ) : null}
            {requiresContinuityOverride || form.holeContinuityOverrideReason.trim().length > 0 ? (
              <label className="mt-3 block text-sm text-ink-700">
                <span className="mb-1 block">Depth continuity override reason</span>
                <textarea
                  value={form.holeContinuityOverrideReason}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      holeContinuityOverrideReason: event.target.value
                    }))
                  }
                  className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm outline-none ring-brand-300 focus:ring"
                  rows={2}
                  placeholder="Add a short reason for the depth difference."
                />
              </label>
            ) : null}
            {moneyVisible ? (
              <div className="mt-3 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
              Estimated revenue (preview):{" "}
              <span className="font-semibold text-ink-900">{formatCurrency(estimatedDailyBillable)}</span>
            </div>
            ) : null}
            {guidedBillableInputs.meterMode === "single" && guidedBillableInputs.singleMeterItem ? (
              <p className="mt-2 text-xs text-slate-600">
                Metres drilled today automatically map to{" "}
                <span className="font-medium">{guidedBillableInputs.singleMeterItem.label}</span>.
              </p>
            ) : null}
            {stagedCoverageWarning ? (
              <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                {stagedCoverageWarning}
              </div>
            ) : null}
            {guidedBillableLinesResult.hasStagedAutoAllocation ? (
              <div className="mt-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                <p className="font-semibold text-ink-900">Staged metre allocation (auto)</p>
                <div className="mt-1 space-y-1">
                  {guidedBillableLinesResult.stagedAllocationPreview.filter((line) => line.quantity > 0)
                    .length === 0 ? (
                    <p>No metres from this report range match configured stage bands.</p>
                  ) : (
                    guidedBillableLinesResult.stagedAllocationPreview
                      .filter((line) => line.quantity > 0)
                      .map((line) => (
                        <p key={line.itemCode}>
                          {line.label}: {formatNumber(line.quantity)} {line.unit}
                        </p>
                      ))
                  )}
                </div>
              </div>
            ) : null}
          </div>

          {guidedBillableInputs.extraItems.length > 0 ? (
            <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3">
              <p className="text-sm font-semibold text-ink-900">Project extras (if used today)</p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                {guidedBillableInputs.extraItems.map((item) => (
                  <InputField
                    key={item.itemCode}
                    label={`${item.label} (${item.unit})`}
                    type="number"
                    value={form.billableQuantities[item.itemCode] || ""}
                    onChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        billableQuantities: {
                          ...current.billableQuantities,
                          [item.itemCode]: value
                        }
                      }))
                    }
                  />
                ))}
              </div>
            </div>
          ) : null}

          <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3">
            <p className="text-sm font-semibold text-ink-900">Approved consumables used today</p>
            <p className="mt-1 text-xs text-slate-600">
              Optional. Search approved project consumables, then add what was actually used on this report.
            </p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="text-xs text-ink-700">
                <span className="mb-1 block uppercase tracking-wide text-slate-500">
                  Search consumables
                </span>
                <input
                  value={consumableSearch}
                  onChange={(event) => setConsumableSearch(event.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  placeholder={
                    formConsumablesLoading
                      ? "Loading approved consumables..."
                      : "Search by item name or SKU"
                  }
                  disabled={formConsumablesLoading || !form.projectId}
                />
              </label>
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                <p className="font-semibold text-ink-900">
                  {formConsumablesLoading ? "Refreshing approved pool..." : "Approved pool"}
                </p>
                <p className="mt-1">
                  {formConsumablesLoading
                    ? "Checking approved and available quantities for this project."
                    : `${formConsumablesPool.length} item(s) currently available for use.`}
                </p>
              </div>
            </div>

            {consumableSearch.trim().length > 0 ? (
              <div className="mt-2 max-h-44 overflow-auto rounded-lg border border-slate-200 bg-white">
                {filteredConsumableSearchResults.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-slate-600">
                    No approved consumables match this search.
                  </p>
                ) : (
                  filteredConsumableSearchResults.map((entry) => (
                    <button
                      key={entry.itemId}
                      type="button"
                      onClick={() => {
                        setPendingConsumableItemId(entry.itemId);
                        setPendingConsumableQuantity("1");
                        setConsumableSearch("");
                      }}
                      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-slate-100 px-3 py-2 text-left text-xs text-ink-700 last:border-b-0 hover:bg-slate-50"
                    >
                      <span className="truncate">
                        {entry.itemName} <span className="text-slate-500">({entry.sku})</span>
                      </span>
                      <span className="font-medium text-slate-600">
                        Available {formatNumber(entry.availableNow)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : null}

            {pendingConsumable ? (
              <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-ink-700">
                <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_120px_auto] md:items-end">
                  <div>
                    <p className="font-semibold text-ink-900">
                      {pendingConsumable.itemName}{" "}
                      <span className="text-slate-500">({pendingConsumable.sku})</span>
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      Available {formatNumber(pendingConsumable.availableNow)}
                    </p>
                  </div>
                  <InputField
                    label="Quantity"
                    type="number"
                    value={pendingConsumableQuantity}
                    onChange={setPendingConsumableQuantity}
                  />
                  <div className="flex items-center gap-2 pb-1">
                    <button
                      type="button"
                      onClick={addPendingConsumableToStaged}
                      className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
                    >
                      Use
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingConsumableItemId("");
                        setPendingConsumableQuantity("1");
                      }}
                      className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="mt-3 rounded-lg border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Used in this report
              </div>
              {stagedConsumables.length === 0 ? (
                <p className="px-3 py-2 text-xs text-slate-600">No consumables added yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {stagedConsumables.map((row) => {
                    const pool = consumablesPoolByItemId.get(row.itemId);
                    return (
                      <div
                        key={row.itemId}
                        className="grid gap-2 px-3 py-2 text-xs text-ink-700 md:grid-cols-[minmax(0,1fr)_140px_auto]"
                      >
                        <div>
                          <p className="font-medium text-ink-900">
                            {row.itemName} <span className="text-slate-500">({row.sku})</span>
                          </p>
                          <p className="mt-0.5 text-slate-600">
                            Available {formatNumber(pool?.availableNow || 0)}
                          </p>
                        </div>
                        <InputField
                          label="Quantity"
                          type="number"
                          value={row.quantity}
                          onChange={(value) =>
                            setStagedConsumables((current) =>
                              current.map((entry) =>
                                entry.itemId === row.itemId
                                  ? {
                                      ...entry,
                                      quantity: value
                                    }
                                  : entry
                              )
                            )
                          }
                        />
                        <div className="flex items-center justify-end pb-1">
                          <button
                            type="button"
                            onClick={() =>
                              setStagedConsumables((current) =>
                                current.filter((entry) => entry.itemId !== row.itemId)
                              )
                            }
                            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <label className="text-sm text-ink-700 lg:col-span-4">
            <span className="mb-1 block">Comments</span>
            <textarea
              value={form.comments}
              onChange={(event) => setForm((current) => ({ ...current, comments: event.target.value }))}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none ring-brand-300 focus:ring"
              rows={4}
            />
          </label>
          <Link href={spendingReportsHref} className="cl-btn text justify-start">
            View past reports
          </Link>
        </div>
      </details>

      <div className="mt-2.5 px-1 py-1">
        <DrillingStockRequestPanel projectId={form.projectId} rigId={form.rigId} triggerLabel="Request stock" triggerClassName="cl-btn text" />
      </div>

      {blockedReason ? <PlodFormError message={blockedReason} saving={formSaving} /> : null}

      <div
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[#d2d2d7] bg-[#f5f5f7]/[.94] px-4 pb-[max(30px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl lg:static lg:mt-[18px] lg:border-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none"
        data-testid="plod-submit-bar"
      >
        <button type="submit" disabled={formSaving} className="cl-btn lg">
          {formSaving ? "Submitting..." : formMode === "edit" ? "Resubmit for approval" : "Submit for approval"}
        </button>
      </div>
    </form>
  );
}

const NEW_HOLE = "__new_hole__";

/** A mockup field card with a dropdown (build.py field()): caps label, the value, a grey chevron; the real select sits on top, invisible. */
function ClearSelectCard({
  label,
  value,
  display,
  options,
  onChange,
  required
}: {
  label: string;
  value: string;
  display: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  return (
    <div className="relative flex items-center justify-between rounded-[14px] bg-white px-4 py-3">
      <div className="min-w-0">
        <div className="cl-cap" style={{ fontSize: 12 }}>
          {label}
        </div>
        <div className="truncate text-[17px] font-medium">{display}</div>
      </div>
      <ClearIcon name="down" className="shrink-0 text-[#aaa]" />
      <select
        aria-label={label}
        value={value}
        required={required}
        onChange={(event) => onChange(event.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      >
        {value === "" ? <option value="">Choose</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.hint ? `${option.label} (${option.hint})` : option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A mockup hours tile (build.py num()): caps label, then - / the value / + in half-hour steps (0..24). */
function ClearHoursCard({ label, value, onChange }: { label: string; value: string; onChange: (next: string) => void }) {
  return (
    <div className="rounded-[14px] bg-white px-3.5 py-3">
      <div className="cl-cap" style={{ fontSize: 12 }}>
        {label}
      </div>
      <div className="mt-1.5 flex items-center justify-between">
        <button type="button" className="cl-round" style={{ width: 30, height: 30 }} aria-label={`Decrease ${label}`} disabled={!canStepDown(value)} onClick={() => onChange(stepHoursText(value, -1))}>
          <ClearIcon name="minus" size={16} />
        </button>
        <input
          type="number"
          inputMode="decimal"
          step="any"
          min={0}
          aria-label={label}
          value={value}
          placeholder="0"
          onChange={(event) => onChange(event.target.value)}
          className="cl-num !min-h-0 -my-1.5 h-11 w-16 min-w-0 border-0 !bg-transparent !shadow-none p-0 text-center text-[22px] font-semibold outline-none [appearance:textfield] focus:ring-0 [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button type="button" className="cl-round" style={{ width: 30, height: 30 }} aria-label={`Increase ${label}`} disabled={!canStepUp(value)} onClick={() => onChange(stepHoursText(value, 1))}>
          <ClearIcon name="plus" size={16} />
        </button>
      </div>
    </div>
  );
}
