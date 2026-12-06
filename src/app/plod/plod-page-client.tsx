"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PlodFormFromController } from "@/app/plod/plod-form-from-controller";
import { usePlodEntryController } from "@/app/plod/use-plod-entry-controller";
import { ClearIcon } from "@/components/clear/clear-icon";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import { formatLocalDay, formatPlodDate } from "@/lib/projects-list";

/**
 * "Log today's plod" (mockup round1 after/plod-phone.png, plod-desktop.png): back link with the project, the big title and the "filled in for you"
 * line, then the short plod form. On a laptop it is the mockup's centred 520px column. Without a project it asks which one first.
 */
export function PlodPageClient() {
  const searchParams = useSearchParams();
  const { filters } = useAnalyticsFilters();
  const projectId = searchParams.get("projectId") || (filters.projectId !== "all" ? filters.projectId : "");
  const [saved, setSaved] = useState(false);
  const plod = usePlodEntryController({
    open: true,
    projectId,
    defaultShift: "DAY",
    onSaved: () => setSaved(true),
    onClose: () => undefined
  });
  const projectName = plod.formProject?.name;
  const day = formatPlodDate(plod.form.date) || formatLocalDay(new Date());

  return (
    <div className="mx-auto w-full lg:w-[520px]" data-testid="plod-page">
      <Link href="/projects" className="cl-sub cl-hit flex items-center gap-1">
        <ClearIcon name="chev" size={16} style={{ transform: "rotate(180deg)" }} />
        {projectName || "Projects"}
      </Link>
      <h1 className="cl-h-large mb-0.5 mt-1">Log today&apos;s plod</h1>
      <p className="cl-sub">{day} · filled in for you, change only what differs</p>

      {saved ? (
        <div role="status" className="cl-card mt-4 p-5">
          <p className="cl-h-title">Plod submitted for approval</p>
          <p className="cl-sub mt-1">The office will check it. You can log another or go back to your projects.</p>
          <div className="mt-4 grid gap-2.5">
            <Link href="/projects" className="cl-btn">
              Back to projects
            </Link>
            <button type="button" className="cl-btn grey" onClick={() => setSaved(false)}>
              Log another plod
            </button>
          </div>
        </div>
      ) : !projectId ? (
        <div className="mt-4" data-testid="plod-pick-project">
          <p className="cl-cap mb-2">Pick a project</p>
          {plod.referencesLoading ? <p className="cl-sub">Loading projects...</p> : null}
          {!plod.referencesLoading && plod.reportableProjects.length === 0 ? <p className="cl-sub">No active projects to log against.</p> : null}
          {plod.reportableProjects.map((project) => (
            <Link key={project.id} href={`/plod?projectId=${encodeURIComponent(project.id)}`} className="cl-card mt-2.5 flex items-center justify-between px-5 py-4">
              <span>
                <span className="cl-h-title block">{project.name}</span>
                <span className="cl-sub" style={{ fontSize: 14 }}>
                  {project.client.name}
                </span>
              </span>
              <ClearIcon name="chev" className="text-[#aaa]" />
            </Link>
          ))}
        </div>
      ) : plod.referencesLoading && !plod.formProject ? (
        <p className="cl-sub mt-4">Loading the plod form...</p>
      ) : (
        <PlodFormFromController plod={plod} reportsHref={`/spending?view=drilling-reports&projectId=${encodeURIComponent(projectId)}`} />
      )}
    </div>
  );
}
