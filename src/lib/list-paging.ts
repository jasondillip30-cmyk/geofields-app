// GF-9: shared "last 90 days + load more" paging for the plod, expense, breakdown and requisition lists.
//
// Opt-in: a request is paged only when it sends `limit` or `cursor`. Callers that send neither (dashboards,
// profit, totals, scripts) keep the full, unpaged result so their numbers do not change.
//
// Paged requests:
// - default window = the last 90 days (UTC day boundary) unless the caller sends `from`/`to` or `window=all`;
// - the sort is total (date, createdAt, id) so pages never repeat or skip a row;
// - the cursor is a keyset token of the last row's sort values + id (not a Prisma row-id lookup), so a row
//   that is approved or deleted between pages does not skip the next row or end the list;
// - rows that still need action (pending approval, open breakdown) are never hidden by the window.

export const DEFAULT_WINDOW_DAYS = 90;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

export type ListSortDirection = "asc" | "desc";

export interface ListCursor {
  id: string;
  sort: string[];
  direction: ListSortDirection;
}

export interface ListPaging {
  limit: number;
  cursor: ListCursor | null;
  /** Start of the default window, or null when the caller sent from/to or window=all. */
  windowFrom: Date | null;
  windowAll: boolean;
  direction: ListSortDirection;
}

export type ListPagingResult =
  | { ok: true; paging: ListPaging | null }
  | { ok: false; message: string };

export function startOfUtcDay(value: Date) {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

export function defaultWindowStart(now: Date = new Date(), days: number = DEFAULT_WINDOW_DAYS) {
  const day = startOfUtcDay(now);
  day.setUTCDate(day.getUTCDate() - days);
  return day;
}

export function encodeListCursor(cursor: ListCursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeListCursor(raw: string): ListCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<ListCursor>;
    if (
      !parsed ||
      typeof parsed.id !== "string" ||
      parsed.id.length === 0 ||
      !Array.isArray(parsed.sort) ||
      parsed.sort.some((value) => typeof value !== "string") ||
      (parsed.direction !== "asc" && parsed.direction !== "desc")
    ) {
      return null;
    }
    return { id: parsed.id, sort: parsed.sort, direction: parsed.direction };
  } catch {
    return null;
  }
}

export function cursorFromRow(
  row: { id: string },
  sortValues: Array<Date | number | string>,
  direction: ListSortDirection
) {
  return encodeListCursor({
    id: row.id,
    direction,
    sort: sortValues.map((value) => (value instanceof Date ? value.toISOString() : String(value)))
  });
}

export function parseListPaging(
  params: URLSearchParams,
  options: { hasExplicitRange: boolean; now?: Date }
): ListPagingResult {
  const limitRaw = params.get("limit");
  const cursorRaw = params.get("cursor");
  if (limitRaw === null && cursorRaw === null) {
    return { ok: true, paging: null };
  }

  let limit = DEFAULT_PAGE_SIZE;
  if (limitRaw !== null) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return { ok: false, message: "limit must be a whole number of at least 1." };
    }
    limit = Math.min(parsed, MAX_PAGE_SIZE);
  }

  const raw = cursorRaw && cursorRaw.trim() ? cursorRaw.trim() : null;
  let cursor: ListCursor | null = null;
  if (raw) {
    if (!CURSOR_PATTERN.test(raw)) {
      return { ok: false, message: "cursor is not valid. Reload the list." };
    }
    cursor = decodeListCursor(raw);
    if (!cursor) {
      return { ok: false, message: "cursor is not valid. Reload the list." };
    }
  }

  const direction = params.get("order") === "asc" ? "asc" : "desc";
  if (cursor && cursor.direction !== direction) {
    return { ok: false, message: "cursor is not valid. Reload the list." };
  }

  const windowAll = params.get("window") === "all";
  const windowFrom = options.hasExplicitRange || windowAll ? null : defaultWindowStart(options.now);
  return { ok: true, paging: { limit, cursor, windowFrom, windowAll, direction } };
}

/** Prisma take for one page: ask for one extra row to learn whether another page exists. */
export function prismaPageArgs(paging: ListPaging) {
  return { take: paging.limit + 1 };
}

/**
 * Keyset predicate for the next page. Does not look the cursor row up by id, so a row that has left
 * the filter or been deleted cannot skip the following row or end the list.
 */
export function keysetWhere(cursor: ListCursor | null, sortFields: string[]) {
  if (!cursor) return null;
  const fields = [...sortFields, "id"];
  const sort = [...cursor.sort, cursor.id];
  if (cursor.sort.length !== sortFields.length) return null;

  const cmp = cursor.direction === "asc" ? "gt" : "lt";
  const branches = fields.map((_, index) => {
    const equals = Object.fromEntries(
      fields.slice(0, index).map((field, fieldIndex) => [field, keysetValue(field, sort[fieldIndex])])
    );
    const field = fields[index];
    return { ...equals, [field]: { [cmp]: keysetValue(field, sort[index]) } };
  });
  return branches.length === 1 ? branches[0] : { OR: branches };
}

function keysetValue(field: string, raw: string) {
  if (field === "id") return raw;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber)) return asNumber;
  }
  const asDate = new Date(raw);
  if (!Number.isNaN(asDate.getTime()) && (raw.includes("T") || raw.includes("-"))) return asDate;
  return raw;
}

export function andWhere<T extends object>(base: T, extra: object | null | undefined): T {
  if (!extra || Object.keys(extra).length === 0) return base;
  return { AND: [base, extra] } as T;
}

export interface PageSlice<T> {
  rows: T[];
  nextCursor: string | null;
}

/** Trim the extra row and encode a keyset cursor from the last visible row. */
export function sliceListPage<T extends { id: string }>(
  rows: T[],
  limit: number,
  encode: (row: T) => string
): PageSlice<T> {
  if (rows.length <= limit) {
    return { rows, nextCursor: null };
  }
  const page = rows.slice(0, limit);
  return { rows: page, nextCursor: encode(page[page.length - 1]) };
}

function compareSortTuple(left: string[], leftId: string, right: string[], rightId: string) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? leftId;
    const b = right[index] ?? rightId;
    const aNum = Number(a);
    const bNum = Number(b);
    if (Number.isFinite(aNum) && Number.isFinite(bNum) && a !== "" && b !== "" && !/[^0-9.]/.test(a) && !/[^0-9.]/.test(b)) {
      if (aNum !== bNum) return aNum < bNum ? -1 : 1;
      continue;
    }
    const aDate = new Date(a);
    const bDate = new Date(b);
    if (!Number.isNaN(aDate.getTime()) && !Number.isNaN(bDate.getTime()) && (a.includes("T") || a.includes("-")) && (b.includes("T") || b.includes("-"))) {
      if (aDate.getTime() !== bDate.getTime()) return aDate.getTime() < bDate.getTime() ? -1 : 1;
      continue;
    }
    if (a !== b) return a < b ? -1 : 1;
  }
  if (leftId === rightId) return 0;
  return leftId < rightId ? -1 : 1;
}

function isAfterCursor(rowId: string, rowSort: string[], cursor: ListCursor) {
  const comparison = compareSortTuple(rowSort, rowId, cursor.sort, cursor.id);
  return cursor.direction === "asc" ? comparison > 0 : comparison < 0;
}

/** Page an already sorted in-memory list using the same keyset cursor as the Prisma lists. */
export function pageSortedRows<T extends { id: string }>(
  sortedRows: T[],
  paging: Pick<ListPaging, "limit" | "cursor" | "direction">,
  sortValues: (row: T) => Array<Date | number | string>
): PageSlice<T> {
  const start = paging.cursor
    ? sortedRows.findIndex((row) =>
        isAfterCursor(
          row.id,
          sortValues(row).map((value) => (value instanceof Date ? value.toISOString() : String(value))),
          paging.cursor as ListCursor
        )
      )
    : 0;
  const from = start < 0 ? sortedRows.length : start;
  return sliceListPage(sortedRows.slice(from, from + paging.limit + 1), paging.limit, (row) =>
    cursorFromRow(row, sortValues(row), paging.direction)
  );
}

export function listPagingMeta(paging: ListPaging, nextCursor: string | null) {
  return {
    limit: paging.limit,
    nextCursor,
    hasMore: nextCursor !== null,
    windowDays: paging.windowFrom ? DEFAULT_WINDOW_DAYS : null,
    windowFrom: paging.windowFrom ? paging.windowFrom.toISOString() : null
  };
}

/** Use when a pending-status exemption (or similar) means the default window was not applied. */
export function listPagingMetaForAppliedWindow(
  paging: ListPaging,
  nextCursor: string | null,
  appliedWindow: { gte?: Date; lte?: Date } | null
) {
  const windowApplied = Boolean(
    paging.windowFrom && appliedWindow?.gte && appliedWindow.gte.getTime() === paging.windowFrom.getTime()
  );
  return listPagingMeta(windowApplied ? paging : { ...paging, windowFrom: null }, nextCursor);
}

/** Date filter for a paged list: the caller's own range wins; otherwise the 90-day window. */
export function windowedDateFilter(
  paging: ListPaging | null,
  range: { gte?: Date; lte?: Date } | null
): { gte?: Date; lte?: Date } | null {
  if (range && (range.gte || range.lte)) return range;
  return paging?.windowFrom ? { gte: paging.windowFrom } : null;
}
