// Scout F-RA10: the server side of "one plod per date + shift + hole" (company-scoped client). There is no unique index (that would need a
// migration), so two submits in the same instant can still both pass; the check covers every normal submit and edit.
import { prisma } from "@/lib/prisma";

/** The id of another report on the same project, date (UTC day), shift and hole (no case, no outer spaces), or null. No shift: no check. */
export async function findDuplicatePlodId(input: { projectId: string; holeNumber: string; date: string; shift: string | null | undefined; excludeReportId?: string }) {
  if (input.shift !== "DAY" && input.shift !== "NIGHT") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return null;
  const start = new Date(`${input.date}T00:00:00.000Z`);
  if (!Number.isFinite(start.getTime())) return null;
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const row = await prisma.drillReport.findFirst({
    where: {
      projectId: input.projectId,
      shift: input.shift,
      date: { gte: start, lt: end },
      holeNumber: { equals: input.holeNumber.trim(), mode: "insensitive" },
      ...(input.excludeReportId ? { id: { not: input.excludeReportId } } : {})
    },
    select: { id: true },
    orderBy: { createdAt: "asc" }
  });
  return row?.id ?? null;
}
