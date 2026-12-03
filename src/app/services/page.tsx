"use client";

import { useCallback, useEffect, useState } from "react";

import { AccessGate } from "@/components/layout/access-gate";
import { useRole } from "@/components/layout/role-provider";
import { ServiceRequestForm } from "@/components/services/service-request-form";
import { ServiceRequestList } from "@/components/services/service-request-list";
import type { ProjectOption, RigOption, ServiceRequestRow } from "@/components/services/service-types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { canRaiseOrPostServiceRequisition } from "@/lib/service-requisition";

export default function ServicesPage() {
  const { role } = useRole();
  const canRaise = canRaiseOrPostServiceRequisition(role);
  const [rows, setRows] = useState<ServiceRequestRow[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [rigs, setRigs] = useState<RigOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const [requests, projectsRes, rigsRes] = await Promise.all([
        fetch("/api/requisitions?type=PROJECT_SERVICE", { cache: "no-store" }),
        fetch("/api/projects", { cache: "no-store" }),
        fetch("/api/rigs", { cache: "no-store" })
      ]);
      if (!requests.ok) throw new Error("Service requests could not be loaded.");
      setRows(((await requests.json()) as { data: ServiceRequestRow[] }).data);
      const projectData = projectsRes.ok ? ((await projectsRes.json()) as { data: Array<{ id: string; name: string; clientId: string }> }).data : [];
      const rigData = rigsRes.ok ? ((await rigsRes.json()) as { data: Array<{ id: string; rigCode?: string; name?: string }> }).data : [];
      setProjects(projectData.map((entry) => ({ id: entry.id, name: entry.name, clientId: entry.clientId })));
      setRigs(rigData.map((entry) => ({ id: entry.id, name: entry.name || entry.rigCode || "Unnamed rig" })));
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Service requests could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AccessGate permission="requisitions:view">
      <div className="gf-page-stack">
        <section className="gf-page-header">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900 md:text-[1.7rem]">Services</h1>
          <p className="mt-1 text-sm text-slate-600">
            Record truck hire, crane hire, other site services and fuel pumped to a rig. A request is not a cost: the cost
            is recorded once, when the invoice is posted.
          </p>
        </section>
        {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</div>}
        {notice && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div>}
        {canRaise && (
          <Card title="Record a service">
            {showForm ? (
              <ServiceRequestForm
                projects={projects}
                rigs={rigs}
                onCancel={() => setShowForm(false)}
                onCreated={() => { setShowForm(false); setNotice("Request submitted. It needs a Manager or Admin to approve it."); void load(); }}
              />
            ) : (
              <Button type="button" onClick={() => { setNotice(null); setShowForm(true); }}>Record a service</Button>
            )}
          </Card>
        )}
        <Card title="Service requests">
          {loading ? (
            <p className="text-sm text-ink-600">Loading service requests…</p>
          ) : (
            <ServiceRequestList rows={rows} onChanged={(message) => { if (message) setNotice(message); void load(); }} />
          )}
        </Card>
      </div>
    </AccessGate>
  );
}
