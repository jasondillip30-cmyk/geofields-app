// Wave 2: read-only list of imported historical drilling summaries (DrillingSummary). GET only: there is no create, edit or delete route
// (rows change only through the audited re-import replace, see docs/audited-replace.md).
// - Role: "drilling:view", the same permission as the drilling reports list.
// - Tenant: every read goes through the company-scoped client inside withCompanyRequest, so another company's rows and projects are invisible.
// - Filters: projectId, from / to (YYYY-MM-DD, inclusive, on workDate). Bad input is a 400.
// - Always paged (keyset on workDate, createdAt, id; GF-9 list-paging): limit (default 50, max 200) and cursor. No default date window: these are
//   historical rows, so the newest first, all dates, unless from / to narrow it.
// - Money: billableAmount / billableBasis (priced once at import by the billing feed) are returned ONLY to roles with finance:view whose cost toggle (dec4 §1)
//   is ON in this company; for everyone else the keys are absent. Rates are never returned here.
import type { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { pageMoneyVisible } from "@/lib/cost-visibility-pages";
import { withCompanyRequest } from "@/lib/db/company-context";
import { andWhere, cursorFromRow, keysetWhere, listPagingMeta, parseListPaging, prismaPageArgs, sliceListPage } from "@/lib/list-paging";
import { prisma } from "@/lib/prisma";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function parseDay(raw: string | null): Date | null | "bad" {
  if (raw === null || raw.trim() === "") return null;
  const t = raw.trim();
  if (!ISO_DATE.test(t)) return "bad";
  const d = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t ? "bad" : d;
}

const fixed = (v: { toFixed(n: number): string } | null) => (v == null ? null : v.toFixed(2));

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "drilling:view");
  if (!auth.ok) return auth.response;

  const search = request.nextUrl.searchParams;
  const projectRaw = search.get("projectId");
  const projectId = projectRaw && projectRaw !== "all" ? projectRaw.trim() : null;
  if (projectId !== null && !ID.test(projectId)) return NextResponse.json({ message: "projectId is not valid." }, { status: 400 });
  const from = parseDay(search.get("from"));
  const to = parseDay(search.get("to"));
  if (from === "bad" || to === "bad") return NextResponse.json({ message: "from and to must be dates as YYYY-MM-DD." }, { status: 400 });
  if (from && to && to < from) return NextResponse.json({ message: "to is before from." }, { status: 400 });

  // Always paged: a request without limit/cursor gets the first page of the default size.
  const params = new URLSearchParams(search);
  if (!params.has("limit") && !params.has("cursor")) params.set("limit", "50");
  const parsed = parseListPaging(params, { hasExplicitRange: true });
  if (!parsed.ok || !parsed.paging) return NextResponse.json({ message: parsed.ok ? "paging is not valid." : parsed.message }, { status: 400 });
  const paging = parsed.paging;

  const where: Prisma.DrillingSummaryWhereInput = {
    ...(projectId ? { projectId } : {}),
    ...(from || to ? { workDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {})
  };
  const dir = paging.direction;
  const [rows, projects, total] = await Promise.all([
    prisma.drillingSummary.findMany({
      where: andWhere(where, keysetWhere(paging.cursor, ["workDate", "createdAt"])),
      orderBy: [{ workDate: dir }, { createdAt: dir }, { id: dir }],
      select: {
        id: true, workDate: true, createdAt: true, holeNumber: true, plodRef: true, areaLocation: true,
        fromMeter: true, toMeter: true, metres: true, workHours: true, packMoveSet: true, entrySource: true, billableAmount: true, billableBasis: true,
        project: { select: { id: true, name: true } }, rig: { select: { id: true, rigCode: true } }
      },
      ...prismaPageArgs(paging)
    }),
    prisma.project.findMany({ where: { drillingSummaries: { some: {} } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.drillingSummary.count({ where })
  ]);
  const page = sliceListPage(rows, paging.limit, (row) => cursorFromRow(row, [row.workDate, row.createdAt], dir));

  // Sentinel residual R1 (Redesign A review): money needs finance:view AS WELL AS the cost toggle; the toggle never grants it to Field or Staff.
  const costsVisible = pageMoneyVisible(auth.session.role, await canSeeCosts(auth.session.role));
  return NextResponse.json({
    costsVisible,
    data: page.rows.map((r) => ({
      id: r.id, workDate: r.workDate.toISOString().slice(0, 10), project: r.project, rig: r.rig, holeNumber: r.holeNumber, plodRef: r.plodRef,
      areaLocation: r.areaLocation, fromMeter: fixed(r.fromMeter), toMeter: fixed(r.toMeter), metres: fixed(r.metres), workHours: fixed(r.workHours),
      packMoveSet: fixed(r.packMoveSet), entrySource: r.entrySource,
      ...(costsVisible ? { billableAmount: fixed(r.billableAmount), billableBasis: r.billableBasis } : {})
    })),
    total,
    filterOptions: { projects },
    paging: listPagingMeta(paging, page.nextCursor)
  });
}

export const GET = withCompanyRequest(handleGET);
