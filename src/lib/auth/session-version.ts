// The one place that decides when a user's sessions end (spec multi-company 3.2, Sentinel P2 F6).
// A token carries User.sessionVersion (`sv`); resolveActiveSession rejects a token whose `sv` is no longer the
// user's. Any write that changes `role`, `isActive` or `passwordHash` of an existing user must spread this into
// its `data` (arch:guard "session-version" fails a user.update / updateMany / upsert that does not).
export type SessionVersionChange = {
  roleChanged?: boolean;
  activeChanged?: boolean;
  passwordChanged?: boolean;
};

/** `data` fragment: bumps sessionVersion when the change invalidates existing sessions, else nothing. */
export function sessionVersionBump(change: SessionVersionChange): { sessionVersion?: { increment: 1 } } {
  return change.roleChanged || change.activeChanged || change.passwordChanged ? { sessionVersion: { increment: 1 } } : {};
}
