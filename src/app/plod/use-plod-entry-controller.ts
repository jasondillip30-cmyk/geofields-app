"use client";

// The create-plod controller (projects, hole progress, consumables, derived depths and billable lines, save). Shared by the /plod page and the
// Spending "+ New report" dialog so both submit the same payload through persistDrillingReport.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  loadDrillingConsumablesPool,
  loadDrillingReferenceData,
  loadProjectHoleProgress
} from "@/app/drilling-reports/drilling-reports-page-data";
import { useDrillingReportsFormDerived } from "@/app/drilling-reports/drilling-reports-page-form-derived";
import {
  buildCreateFormFromScopedProject,
  buildFormStateForProjectChange
} from "@/app/drilling-reports/drilling-reports-page-form-state";
import {
  emitDrillingAnalyticsRefresh,
  persistDrillingReport
} from "@/app/drilling-reports/drilling-reports-page-save";
import type {
  DrillReportFormState,
  HoleProgressSummary,
  ProjectConsumablePoolItem,
  ProjectOption,
  StagedConsumableLine
} from "@/app/drilling-reports/drilling-reports-page-types";
import { createEmptyForm } from "@/app/drilling-reports/drilling-reports-page-utils";
import { formatNumber } from "@/lib/utils";

export function usePlodEntryController({
  open,
  projectId,
  onSaved,
  onClose,
  defaultShift
}: {
  open: boolean;
  projectId: string;
  onSaved: () => void;
  onClose: () => void;
  /** Pre-select a shift on a new plod ("filled in for you"); the crew can switch it. */
  defaultShift?: "DAY" | "NIGHT";
}) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [form, setForm] = useState<DrillReportFormState>(() => createEmptyForm(projectId, ""));
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [requiresContinuityOverride, setRequiresContinuityOverride] = useState(false);
  const [holeProgressByProject, setHoleProgressByProject] = useState<
    Record<string, HoleProgressSummary[]>
  >({});
  const [holeProgressLoading, setHoleProgressLoading] = useState(false);
  const [formConsumablesPool, setFormConsumablesPool] = useState<ProjectConsumablePoolItem[]>([]);
  const [formConsumablesLoading, setFormConsumablesLoading] = useState(false);
  const [consumableSearch, setConsumableSearch] = useState("");
  const [pendingConsumableItemId, setPendingConsumableItemId] = useState("");
  const [pendingConsumableQuantity, setPendingConsumableQuantity] = useState("1");
  const [stagedConsumables, setStagedConsumables] = useState<StagedConsumableLine[]>([]);
  const initializedProjectRef = useRef<string>("");

  const reportableProjects = useMemo(
    () =>
      projects.filter(
        (project) => project.status === "ACTIVE" || project.status === "PLANNED"
      ),
    [projects]
  );

  const formProject = useMemo(
    () => projects.find((project) => project.id === form.projectId) || null,
    [form.projectId, projects]
  );

  const formProjectRigOptions = useMemo(() => {
    if (!formProject) {
      return [] as Array<{ id: string; rigCode: string }>;
    }

    const rigsById = new Map<string, { id: string; rigCode: string }>();
    if (formProject.assignedRig) {
      rigsById.set(formProject.assignedRig.id, {
        id: formProject.assignedRig.id,
        rigCode: formProject.assignedRig.rigCode
      });
    }
    if (formProject.backupRig) {
      rigsById.set(formProject.backupRig.id, {
        id: formProject.backupRig.id,
        rigCode: formProject.backupRig.rigCode
      });
    }

    return Array.from(rigsById.values()).sort((left, right) =>
      left.rigCode.localeCompare(right.rigCode)
    );
  }, [formProject]);

  const formProjectRigsLabel = useMemo(() => {
    if (formProjectRigOptions.length === 0) {
      return "No rig assigned";
    }
    return formProjectRigOptions.map((entry) => entry.rigCode).join(" • ");
  }, [formProjectRigOptions]);

  const {
    formProjectBillingItems,
    guidedBillableInputs,
    formProjectHoleProgress,
    nextHoleNumberSuggestion,
    selectedHoleProgress,
    derivedFromMeter,
    derivedToMeter,
    metersDrilledToday,
    stageContextText,
    guidedBillableLinesResult,
    stagedCoverageWarning,
    estimatedDailyBillable,
    consumablesPoolByItemId,
    pendingConsumable,
    filteredConsumableSearchResults
  } = useDrillingReportsFormDerived({
    form,
    formMode: "create",
    formProject,
    holeProgressByProject,
    formConsumablesPool,
    consumableSearch,
    pendingConsumableItemId,
    stagedConsumables
  });

  const derivedHoleNumber =
    form.holeMode === "START_NEW"
      ? form.holeNumber || nextHoleNumberSuggestion
      : form.selectedHoleNumber || form.holeNumber;

  const loadReferences = useCallback(async () => {
    setReferencesLoading(true);
    try {
      const referenceData = await loadDrillingReferenceData();
      setProjects(referenceData.projects);
    } catch {
      setProjects([]);
    } finally {
      setReferencesLoading(false);
    }
  }, []);

  const handleFormProjectChange = useCallback((value: string) => {
    setConsumableSearch("");
    setPendingConsumableItemId("");
    setPendingConsumableQuantity("1");
    setStagedConsumables([]);
    setForm((current) => buildFormStateForProjectChange(current, value));
  }, []);

  const addPendingConsumableToStaged = useCallback(() => {
    if (!pendingConsumable) {
      setFormError("Select a consumable from the approved list first.");
      return;
    }
    const parsedQuantity = Number(pendingConsumableQuantity);
    const quantity = Number.isFinite(parsedQuantity) ? parsedQuantity : 0;
    if (quantity <= 0) {
      setFormError("Consumable quantity must be greater than zero.");
      return;
    }
    if (quantity > pendingConsumable.availableNow) {
      setFormError(
        `Cannot use more than available for ${pendingConsumable.itemName}. Requested ${formatNumber(
          quantity
        )}, available ${formatNumber(pendingConsumable.availableNow)}.`
      );
      return;
    }
    setFormError(null);
    setStagedConsumables((current) => [
      ...current,
      {
        itemId: pendingConsumable.itemId,
        itemName: pendingConsumable.itemName,
        sku: pendingConsumable.sku,
        quantity: String(quantity)
      }
    ]);
    setPendingConsumableItemId("");
    setPendingConsumableQuantity("1");
  }, [pendingConsumable, pendingConsumableQuantity]);

  useEffect(() => {
    if (!open) {
      initializedProjectRef.current = "";
      return;
    }
    setFormError(null);
    setRequiresContinuityOverride(false);
    setConsumableSearch("");
    setPendingConsumableItemId("");
    setPendingConsumableQuantity("1");
    setStagedConsumables([]);
    void loadReferences();
  }, [loadReferences, open]);

  useEffect(() => {
    if (!open || !projectId || projects.length === 0) {
      return;
    }
    if (initializedProjectRef.current === projectId) {
      return;
    }

    const scopedProject = projects.find((project) => project.id === projectId) || null;
    setForm(
      buildCreateFormFromScopedProject({
        scopedProjectId: projectId,
        reportableProjectIds: reportableProjects.map((project) => project.id),
        allProjectIds: projects.map((project) => project.id),
        projectAssignedRigId: scopedProject?.assignedRig?.id || null,
        projectBackupRigId: scopedProject?.backupRig?.id || null
      })
    );
    if (!holeProgressByProject[projectId]) {
      void (async () => {
        setHoleProgressLoading(true);
        try {
          const next = await loadProjectHoleProgress(projectId);
          setHoleProgressByProject((current) => ({
            ...current,
            [projectId]: next
          }));
        } catch {
          setHoleProgressByProject((current) => ({
            ...current,
            [projectId]: []
          }));
        } finally {
          setHoleProgressLoading(false);
        }
      })();
    }
    initializedProjectRef.current = projectId;
  }, [holeProgressByProject, open, projectId, projects, reportableProjects]);

  useEffect(() => {
    if (!open || !form.projectId) {
      setFormConsumablesPool([]);
      return;
    }
    let active = true;
    setFormConsumablesLoading(true);
    (async () => {
      try {
        const data = await loadDrillingConsumablesPool({
          projectId: form.projectId,
          excludeDrillReportId: null
        });
        if (active) {
          setFormConsumablesPool(data);
        }
      } catch {
        if (active) {
          setFormConsumablesPool([]);
        }
      } finally {
        if (active) {
          setFormConsumablesLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [form.projectId, open]);

  useEffect(() => {
    if (!open || !form.projectId) {
      return;
    }
    if (holeProgressByProject[form.projectId]) {
      return;
    }
    let active = true;
    setHoleProgressLoading(true);
    (async () => {
      try {
        const next = await loadProjectHoleProgress(form.projectId);
        if (active) {
          setHoleProgressByProject((current) => ({
            ...current,
            [form.projectId]: next
          }));
        }
      } catch {
        if (active) {
          setHoleProgressByProject((current) => ({
            ...current,
            [form.projectId]: []
          }));
        }
      } finally {
        if (active) {
          setHoleProgressLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [form.projectId, holeProgressByProject, open]);

  useEffect(() => {
    if (!open || !form.projectId) {
      return;
    }
    if (formProjectRigOptions.length === 0) {
      if (form.rigId) {
        setForm((current) => ({ ...current, rigId: "" }));
      }
      return;
    }

    const hasSelectedAllowedRig = formProjectRigOptions.some(
      (rigOption) => rigOption.id === form.rigId
    );
    if (hasSelectedAllowedRig) {
      return;
    }

    const fallbackRigId = formProjectRigOptions[0]?.id || "";
    setForm((current) =>
      current.rigId === fallbackRigId
        ? current
        : {
            ...current,
            rigId: fallbackRigId
          }
    );
  }, [form.projectId, form.rigId, formProjectRigOptions, open]);

  const saveReport = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setFormSaving(true);
      setFormError(null);

      const result = await persistDrillingReport({
        form,
        formMode: "create",
        editingReportId: null,
        formProjectLocation: formProject?.location,
        formProjectRigOptions,
        formProjectBillingItems,
        guidedBillableLinesResult,
        derivedHoleNumber,
        metersDrilledToday,
        derivedFromMeter,
        derivedToMeter,
        requiresContinuityOverride,
        stagedConsumables,
        consumablesPoolByItemId
      });

      if (!result.ok) {
        if (result.requiresContinuityOverride) {
          setRequiresContinuityOverride(true);
        }
        setFormError(result.error || "Failed to save drilling report.");
        setFormSaving(false);
        return;
      }

      emitDrillingAnalyticsRefresh();
      onSaved();
      onClose();
      setForm(createEmptyForm(projectId, formProjectRigOptions[0]?.id || ""));
      setFormSaving(false);
    },
    [
      consumablesPoolByItemId,
      derivedFromMeter,
      derivedHoleNumber,
      derivedToMeter,
      form,
      formProject?.location,
      formProjectBillingItems,
      formProjectRigOptions,
      guidedBillableLinesResult,
      metersDrilledToday,
      onClose,
      onSaved,
      projectId,
      requiresContinuityOverride,
      stagedConsumables
    ]
  );

  // Pre-select the shift on a fresh form (the mockup shows Day already on; one tap switches to Night).
  useEffect(() => {
    if (!open || !defaultShift) return;
    setForm((current) => (current.shift ? current : { ...current, shift: defaultShift }));
  }, [defaultShift, form.projectId, form.shift, open]);

  // "Filled in for you": once the project's holes are known, continue the deepest-progress hole the API lists first, or start the next new
  // hole when the project has none yet. Only fills an untouched choice.
  useEffect(() => {
    if (!open || !form.projectId || holeProgressLoading || !holeProgressByProject[form.projectId]) return;
    const holes = holeProgressByProject[form.projectId];
    setForm((current) => {
      if (current.projectId !== form.projectId || current.holeMode !== "CONTINUE" || current.selectedHoleNumber) return current;
      if (holes.length > 0) return { ...current, selectedHoleNumber: holes[0].holeNumber, holeNumber: holes[0].holeNumber };
      return nextHoleNumberSuggestion ? { ...current, holeMode: "START_NEW", holeNumber: nextHoleNumberSuggestion } : current;
    });
  }, [form.projectId, holeProgressByProject, holeProgressLoading, nextHoleNumberSuggestion, open]);

  return {
    projects,
    referencesLoading,
    form,
    setForm,
    formSaving,
    formError,
    requiresContinuityOverride,
    setRequiresContinuityOverride,
    holeProgressLoading,
    formConsumablesPool,
    formConsumablesLoading,
    consumableSearch,
    setConsumableSearch,
    pendingConsumableQuantity,
    setPendingConsumableQuantity,
    setPendingConsumableItemId,
    stagedConsumables,
    setStagedConsumables,
    reportableProjects,
    formProject,
    formProjectRigOptions,
    formProjectRigsLabel,
    guidedBillableInputs,
    formProjectHoleProgress,
    nextHoleNumberSuggestion,
    selectedHoleProgress,
    derivedFromMeter,
    derivedToMeter,
    stageContextText,
    guidedBillableLinesResult,
    stagedCoverageWarning,
    estimatedDailyBillable,
    consumablesPoolByItemId,
    pendingConsumable,
    filteredConsumableSearchResults,
    addPendingConsumableToStaged,
    handleFormProjectChange,
    saveReport
  };
}

export type PlodEntryController = ReturnType<typeof usePlodEntryController>;
