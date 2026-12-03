"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  SERVICE_TYPES,
  SERVICE_TYPE_DEFINITIONS,
  isServiceNoteRequired,
  isServiceRigRequired,
  type ServiceType
} from "@/lib/service-requisition";
import { readServiceApiError, type ProjectOption, type RigOption } from "./service-types";
import { localDateInputValue } from "@/lib/local-date";

const fieldClass = "w-full rounded-lg border border-slate-200 px-3 py-2 text-base";

// Guided, one-step-at-a-time form: what was hired, where, who and when, then review and submit.
export function ServiceRequestForm({
  projects,
  rigs,
  onCreated,
  onCancel
}: {
  projects: ProjectOption[];
  rigs: RigOption[];
  onCreated: () => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(1);
  const [serviceType, setServiceType] = useState<ServiceType | "">("");
  const [projectId, setProjectId] = useState("");
  const [rigId, setRigId] = useState("");
  const [vendor, setVendor] = useState("");
  const [serviceDate, setServiceDate] = useState(() => localDateInputValue());
  const [estimate, setEstimate] = useState("");
  const [currency, setCurrency] = useState<"USD" | "TZS">("USD");
  const [litres, setLitres] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rigRequired = serviceType ? isServiceRigRequired(serviceType) : false;
  const projectName = projects.find((entry) => entry.id === projectId)?.name || "";
  const rigName = rigs.find((entry) => entry.id === rigId)?.name || "";
  const step2Ready = Boolean(projectId) && (!rigRequired || Boolean(rigId));
  const noteRequired = serviceType ? isServiceNoteRequired(serviceType) : false;
  const step3Ready = Boolean(serviceDate) && (estimate === "" || Number(estimate) > 0) && (!noteRequired || notes.trim().length >= 3);

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/requisitions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "PROJECT_SERVICE",
          serviceType,
          projectId,
          rigId: rigId || null,
          requestedVendorName: vendor.trim() || null,
          serviceDate,
          estimatedAmount: estimate === "" ? null : Number(estimate),
          estimateCurrency: estimate === "" ? null : currency,
          litres: serviceType === "PUMP_TO_RIG_FUEL" && litres !== "" ? Number(litres) : null,
          notes: notes.trim() || null
        })
      });
      if (!response.ok) {
        setError(await readServiceApiError(response, "The service request could not be saved."));
        return;
      }
      onCreated();
    } catch {
      setError("The service request could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="service-request-form">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Step {step} of 4</p>

      {step === 1 && (
        <div className="space-y-2">
          <h3 className="text-lg font-semibold text-ink-900">What is the request for?</h3>
          {SERVICE_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => {
                setServiceType(type);
                setStep(2);
              }}
              className={`w-full rounded-xl border px-4 py-3 text-left text-base ${
                serviceType === type ? "border-brand-600 bg-brand-50" : "border-slate-200 bg-white"
              }`}
            >
              {SERVICE_TYPE_DEFINITIONS[type].label}
            </button>
          ))}
        </div>
      )}

      {step === 2 && serviceType && (
        <div className="space-y-3">
          <h3 className="text-lg font-semibold text-ink-900">Which project{rigRequired ? " and rig" : ""}?</h3>
          <label className="block text-sm text-ink-700">
            <span className="mb-1 block">Project</span>
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)} className={fieldClass}>
              <option value="">Choose a project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </label>
          <label className="block text-sm text-ink-700">
            <span className="mb-1 block">Rig {rigRequired ? "(required)" : "(optional)"}</span>
            <select value={rigId} onChange={(event) => setRigId(event.target.value)} className={fieldClass}>
              <option value="">{rigRequired ? "Choose a rig" : "No rig"}</option>
              {rigs.map((rig) => (
                <option key={rig.id} value={rig.id}>{rig.name}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {step === 3 && serviceType && (
        <div className="space-y-3">
          <h3 className="text-lg font-semibold text-ink-900">Supplier, date and estimate</h3>
          <label className="block text-sm text-ink-700">
            <span className="mb-1 block">Supplier</span>
            <input value={vendor} onChange={(event) => setVendor(event.target.value)} className={fieldClass} />
          </label>
          <label className="block text-sm text-ink-700">
            <span className="mb-1 block">Service date</span>
            <input type="date" value={serviceDate} onChange={(event) => setServiceDate(event.target.value)} className={fieldClass} />
          </label>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <label className="block text-sm text-ink-700">
              <span className="mb-1 block">Estimated amount (optional)</span>
              <input inputMode="decimal" value={estimate} onChange={(event) => setEstimate(event.target.value)} className={fieldClass} />
            </label>
            <label className="block text-sm text-ink-700">
              <span className="mb-1 block">Currency</span>
              <select value={currency} onChange={(event) => setCurrency(event.target.value as "USD" | "TZS")} className={fieldClass}>
                <option value="USD">USD</option>
                <option value="TZS">TZS</option>
              </select>
            </label>
          </div>
          {serviceType === "PUMP_TO_RIG_FUEL" && (
            <label className="block text-sm text-ink-700">
              <span className="mb-1 block">Litres (optional)</span>
              <input inputMode="decimal" value={litres} onChange={(event) => setLitres(event.target.value)} className={fieldClass} />
            </label>
          )}
          <label className="block text-sm text-ink-700">
            <span className="mb-1 block">{noteRequired ? "What is this cost for? (required)" : "Notes (optional)"}</span>
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} className={fieldClass} rows={2} />
          </label>
        </div>
      )}

      {step === 4 && serviceType && (
        <div className="space-y-3">
          <h3 className="text-lg font-semibold text-ink-900">Review and submit</h3>
          <dl className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-ink-800">
            <div><dt className="inline font-medium">Service: </dt><dd className="inline">{SERVICE_TYPE_DEFINITIONS[serviceType].label}</dd></div>
            <div><dt className="inline font-medium">Project: </dt><dd className="inline">{projectName}</dd></div>
            {rigName && <div><dt className="inline font-medium">Rig: </dt><dd className="inline">{rigName}</dd></div>}
            {vendor && <div><dt className="inline font-medium">Supplier: </dt><dd className="inline">{vendor}</dd></div>}
            <div><dt className="inline font-medium">Date: </dt><dd className="inline">{serviceDate}</dd></div>
            {noteRequired && notes.trim() && <div><dt className="inline font-medium">For: </dt><dd className="inline">{notes.trim()}</dd></div>}
            {estimate && <div><dt className="inline font-medium">Estimate: </dt><dd className="inline">{currency} {estimate} (not a cost)</dd></div>}
            {serviceType === "PUMP_TO_RIG_FUEL" && (
              <p className="pt-1 text-amber-800">
                Do not also enter these litres as consumables on a drilling report, or the project is charged twice.
              </p>
            )}
          </dl>
          <p className="text-sm font-medium text-amber-800">This is not a cost until the invoice is posted.</p>
        </div>
      )}

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}

      <div className="flex flex-wrap gap-2">
        {step > 1 && <Button type="button" variant="outline" onClick={() => setStep(step - 1)}>Back</Button>}
        {step === 2 && <Button type="button" disabled={!step2Ready} onClick={() => setStep(3)}>Next</Button>}
        {step === 3 && <Button type="button" disabled={!step3Ready} onClick={() => setStep(4)}>Next</Button>}
        {step === 4 && <Button type="button" disabled={saving} onClick={() => void submit()}>{saving ? "Submitting…" : "Submit request"}</Button>}
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
