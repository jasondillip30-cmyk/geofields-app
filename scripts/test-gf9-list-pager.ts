// GF-9: the "Load more" UI helpers and the pager control (DB-free).
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ListPager } from "../src/components/ui/list-pager";
import { LIST_PAGE_SIZE, applyListPaging, mergeRowsById, readListPaging, type ListPagingMeta } from "../src/lib/paged-list-client";

// Query building: page size always, cursor only for later pages, window=all only when widened.
const first = applyListPaging(new URLSearchParams("projectId=p1&from=2026-01-01"), {});
assert.equal(first.get("limit"), String(LIST_PAGE_SIZE));
assert.equal(first.get("cursor"), null);
assert.equal(first.get("window"), null);
assert.equal(first.get("projectId"), "p1", "existing filters are kept");
const later = applyListPaging(new URLSearchParams("limit=5&cursor=old"), { cursor: "abc", widen: true });
assert.equal(later.get("cursor"), "abc");
assert.equal(later.get("window"), "all");
assert.equal(applyListPaging(new URLSearchParams("window=all&cursor=x"), {}).get("window"), null, "a fresh scope drops window=all and the cursor");

// Reading the meta from either response shape.
const meta: ListPagingMeta = { limit: 50, nextCursor: "n1", hasMore: true, windowDays: 90, windowFrom: "2026-09-03T00:00:00.000Z" };
assert.deepEqual(readListPaging({ data: [], paging: meta }), meta);
assert.deepEqual(readListPaging({ data: [], meta: { paging: meta } }), meta);
assert.equal(readListPaging({ data: [] }), null);
assert.equal(readListPaging(null), null);

// Appending pages never duplicates a row and keeps the order.
const merged = mergeRowsById([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }, { id: "a" }, { id: "d" }]);
assert.deepEqual(merged.map((row) => row.id), ["a", "b", "c", "d"]);
assert.deepEqual(mergeRowsById([], []), []);

// Pager states.
const noop = () => undefined;
const html = (props: Partial<React.ComponentProps<typeof ListPager>>) =>
  renderToStaticMarkup(React.createElement(ListPager, { paging: meta, loading: false, widened: false, onLoadMore: noop, onShowOlder: noop, noun: "plods", ...props }));

const more = html({});
assert.match(more, /Load more/);
assert.match(more, /aria-label="Load more plods"/);
assert.doesNotMatch(more, /Show older than 90 days/);

const windowEnd = html({ paging: { ...meta, hasMore: false, nextCursor: null } });
assert.match(windowEnd, /Showing the last 90 days\./);
assert.match(windowEnd, /Show older than 90 days/);
assert.doesNotMatch(windowEnd, />Load more</);

const widenedEnd = html({ paging: { ...meta, hasMore: false, nextCursor: null }, widened: true });
assert.match(widenedEnd, /Showing all records\./);
assert.doesNotMatch(widenedEnd, /Show older than 90 days/);

const busy = html({ loading: true });
assert.match(busy, /Loading…/);
assert.match(busy, /disabled=""/);

assert.equal(html({ paging: null }), "", "nothing renders for an unpaged list");
const unwindowedEnd = html({ paging: { ...meta, hasMore: false, nextCursor: null, windowDays: null, windowFrom: null } });
assert.equal(unwindowedEnd, "", "an exact date range has no 90-day prompt");

console.log("GF-9 list pager UI checks passed.");
