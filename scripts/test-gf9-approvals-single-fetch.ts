// GF-9 follow-up: the Approvals page must not fetch page 1 of each queue twice on mount.
// usePagedList already loads the queues; the mount effect only refreshes inventory and receipts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(root, "src/app/approvals/page.tsx"), "utf8");
const hook = readFileSync(join(root, "src/components/ui/use-paged-list.ts"), "utf8");
const queues = readFileSync(join(root, "src/app/approvals/use-approvals-queue-paging.ts"), "utf8");

assert.match(hook, /void requestPage\(scope, "replace"\)/, "usePagedList fetches page 1 when a queue mounts");
assert.match(queues, /usePagedList<DrillingApprovalRow>/, "drilling queue uses usePagedList");
assert.match(queues, /usePagedList<RequisitionApprovalRow>/, "requisition queue uses usePagedList");
assert.match(
  page,
  /void refreshApprovalsWorkspace\(false\);/,
  "the mount effect must not refetch the paged queues"
);
assert.match(
  page,
  /\.\.\.\(queues \? \[requisitionRefresh\(\), drillingRefresh\(\)\] : \[\]\)/,
  "a full workspace refresh still reloads the queues after a mutation"
);
assert.doesNotMatch(
  page,
  /useEffect\(\s*\(\)\s*=>\s*\{\s*void refreshApprovalsWorkspace\(\);\s*\},\s*\[refreshApprovalsWorkspace\]\);/,
  "the old double-fetch mount effect must stay gone"
);

console.log("GF-9 approvals single-fetch checks passed.");
