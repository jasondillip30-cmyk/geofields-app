// The one place that decides when sessions end (spec multi-company 3.2, Sentinel P2 F6). Two counters:
// - membership (User.sessionVersion, token `msv`): role, active flag, membership status -> that membership only;
// - account (Account.sessionVersion, token `sv`): password, any 2FA change, Google link, log out everywhere,
//   disabling -> every session of that person in every company.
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

export type AccountSessionChange = "password" | "2fa" | "google_link" | "logout_everywhere" | "disabled";

/** `data` fragment for an Account write that must end all of the person's sessions (arch:guard checks it). */
export function accountSessionVersionBump(_reason: AccountSessionChange): { sessionVersion: { increment: 1 } } {
  return { sessionVersion: { increment: 1 } };
}
