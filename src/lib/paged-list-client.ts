export const LIST_PAGE_SIZE = 50;

export type ListPagingMeta = {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
  windowDays: number | null;
  windowFrom: string | null;
};

export type ListPagingOptions = { cursor?: string | null; widen?: boolean };

type ListPagingPayload = {
  paging?: ListPagingMeta | null;
  meta?: { paging?: ListPagingMeta | null } | null;
};

export function applyListPaging(params: URLSearchParams, { cursor, widen }: ListPagingOptions) {
  params.set("limit", String(LIST_PAGE_SIZE));
  if (cursor) params.set("cursor", cursor);
  else params.delete("cursor");
  if (widen) params.set("window", "all");
  else if (params.get("window") === "all") params.delete("window");
  return params;
}

export function readListPaging(payload: unknown) {
  const response = payload as ListPagingPayload | null | undefined;
  return response?.paging ?? response?.meta?.paging ?? null;
}

export function mergeRowsById<T extends { id: string }>(current: readonly T[], incoming: readonly T[]) {
  const seen = new Set<string>();
  return [...current, ...incoming].filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function readListCounts<T extends Record<string, unknown> = Record<string, unknown>>(payload: unknown) {
  const response = payload as { counts?: T; meta?: { counts?: T } | null } | null | undefined;
  return response?.counts ?? response?.meta?.counts;
}
