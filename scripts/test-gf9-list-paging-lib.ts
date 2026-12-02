import assert from "node:assert/strict";

import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  andWhere,
  cursorFromRow,
  decodeListCursor,
  defaultWindowStart,
  keysetWhere,
  listPagingMetaForAppliedWindow,
  pageSortedRows,
  parseListPaging,
  prismaPageArgs,
  sliceListPage,
  windowedDateFilter
} from "../src/lib/list-paging";

const NOW = new Date("2026-12-02T15:30:00.000Z");
const parse = (query: string, hasExplicitRange = false) =>
  parseListPaging(new URLSearchParams(query), { hasExplicitRange, now: NOW });

// Opt-in: no limit and no cursor means the legacy unpaged result.
assert.deepEqual(parse(""), { ok: true, paging: null });
assert.deepEqual(parse("projectId=p1&from=2026-01-01"), { ok: true, paging: null });

const token = cursorFromRow(
  { id: "row-c" },
  [new Date("2026-11-01T00:00:00.000Z"), new Date("2026-11-01T00:00:00.000Z")],
  "desc"
);
assert.equal(decodeListCursor(token)?.id, "row-c");

// Defaults: page size 50, window = 90 days back from the start of the UTC day.
assert.equal(parse("limit=").ok, false, "empty limit is invalid");
const basic = parse(`cursor=${token}`);
assert.ok(basic.ok && basic.paging);
if (basic.ok && basic.paging) {
  assert.equal(basic.paging.limit, DEFAULT_PAGE_SIZE);
  assert.equal(basic.paging.cursor?.id, "row-c");
  assert.equal(basic.paging.direction, "desc");
  assert.equal(basic.paging.windowFrom?.toISOString(), "2026-09-03T00:00:00.000Z");
}
assert.equal(defaultWindowStart(NOW).toISOString(), "2026-09-03T00:00:00.000Z");

// Limit bounds and validation.
const big = parse("limit=100000");
assert.ok(big.ok && big.paging?.limit === MAX_PAGE_SIZE);
for (const bad of ["limit=0", "limit=-3", "limit=1.5", "limit=abc", "limit=5&cursor=a%20b", "limit=5&cursor=../x", "limit=5&cursor=zzz", "limit=5&cursor=abc123"]) {
  assert.equal(parse(bad).ok, false, bad);
}

// The caller's own range and window=all switch the default window off.
const ranged = parse("limit=10", true);
assert.ok(ranged.ok && ranged.paging && ranged.paging.windowFrom === null);
const all = parse("limit=10&window=all");
assert.ok(all.ok && all.paging && all.paging.windowFrom === null && all.paging.windowAll);

// Window filter: own range wins, then the default window, else nothing.
const paging = basic.ok ? basic.paging : null;
const ownRange = { gte: new Date("2026-01-01") };
assert.equal(windowedDateFilter(paging, ownRange), ownRange);
assert.deepEqual(windowedDateFilter(paging, null), { gte: new Date("2026-09-03T00:00:00.000Z") });
assert.equal(windowedDateFilter(null, null), null);
assert.equal(windowedDateFilter(all.ok ? all.paging : null, null), null);

// Prisma args only take one extra row; the cursor is applied as a keyset where, not skip:1.
assert.deepEqual(prismaPageArgs({ limit: 3, cursor: null, windowFrom: null, windowAll: false, direction: "desc" }), { take: 4 });
assert.deepEqual(prismaPageArgs({ limit: 3, cursor: decodeListCursor(token), windowFrom: null, windowAll: false, direction: "desc" }), { take: 4 });
assert.deepEqual(keysetWhere(decodeListCursor(token), ["date", "createdAt"]), {
  OR: [
    { date: { lt: new Date("2026-11-01T00:00:00.000Z") } },
    { date: new Date("2026-11-01T00:00:00.000Z"), createdAt: { lt: new Date("2026-11-01T00:00:00.000Z") } },
    { date: new Date("2026-11-01T00:00:00.000Z"), createdAt: new Date("2026-11-01T00:00:00.000Z"), id: { lt: "row-c" } }
  ]
});
assert.deepEqual(andWhere({ projectId: "p1" }, keysetWhere(decodeListCursor(token), ["date", "createdAt"])), { AND: [{ projectId: "p1" }, keysetWhere(decodeListCursor(token), ["date", "createdAt"])] });

const rows = ["a", "b", "c", "d", "e"].map((id, index) => ({ id, stamp: 10 - index }));
const encode = (row: (typeof rows)[number]) => cursorFromRow(row, [row.stamp], "desc");
assert.deepEqual(
  sliceListPage(rows.slice(0, 4), 3, encode).rows.map((row) => row.id),
  ["a", "b", "c"]
);
assert.equal(decodeListCursor(sliceListPage(rows.slice(0, 4), 3, encode).nextCursor || "")?.id, "c");
assert.equal(sliceListPage(rows.slice(0, 3), 3, encode).nextCursor, null);

// In-memory paging walks the whole list exactly once, in order, even if the cursor row later disappears.
const seen: string[] = [];
let cursor: string | null = null;
for (let guard = 0; guard < 10; guard += 1) {
  const page: { rows: typeof rows; nextCursor: string | null } = pageSortedRows(rows, { limit: 2, cursor: cursor ? decodeListCursor(cursor) : null, direction: "desc" }, (row) => [row.stamp]);
  seen.push(...page.rows.map((row) => row.id));
  if (!page.nextCursor) break;
  cursor = page.nextCursor;
}
assert.deepEqual(seen, ["a", "b", "c", "d", "e"]);

const afterGone = pageSortedRows(
  rows.filter((row) => row.id !== "c"),
  { limit: 2, cursor: decodeListCursor(encode(rows[2])), direction: "desc" },
  (row) => [row.stamp]
);
assert.deepEqual(afterGone.rows.map((row) => row.id), ["d", "e"], "a missing cursor row does not skip the next row or end the list");

const pagingWin = { limit: 10, cursor: null, windowFrom: new Date("2026-09-03T00:00:00.000Z"), windowAll: false, direction: "desc" as const };
assert.equal(listPagingMetaForAppliedWindow(pagingWin, "n1", { gte: pagingWin.windowFrom }).windowDays, 90);
assert.equal(listPagingMetaForAppliedWindow(pagingWin, null, null).windowDays, null, "pending exemption clears the window in the meta");
assert.equal(listPagingMetaForAppliedWindow(pagingWin, null, { gte: new Date("2026-01-01") }).windowDays, null);

console.log("GF-9 list paging helper checks passed.");
