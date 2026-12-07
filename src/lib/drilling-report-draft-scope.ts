/**
 * Sentinel C-15.2: a DRAFT plod is visible to its author, plus Office, Admin and Manager.
 * Field and Staff must not list someone else's draft.
 *
 * Review rights are listed here rather than via canManageDrillingApprovalActions, which on
 * this branch is Admin/Manager only and also gates elevated edit / reopen.
 */
export function canReviewDraftPlods(role: string | null | undefined) {
  return role === "ADMIN" || role === "MANAGER" || role === "OFFICE";
}

export function withDraftPlodListScope<T extends Record<string, unknown>>(
  where: T,
  args: { userId: string; role: string | null | undefined; approvalStatus?: string | null }
): T {
  if (canReviewDraftPlods(args.role)) {
    return where;
  }

  if (args.approvalStatus === "DRAFT") {
    return { ...where, submittedById: args.userId };
  }

  if (args.approvalStatus) {
    return where;
  }

  return {
    ...where,
    OR: [{ approvalStatus: { not: "DRAFT" } }, { submittedById: args.userId }]
  };
}
