"use client";

import { useCallback, useEffect, useState } from "react";

import { AppIcon } from "@/components/brand/brand";
import { useRole } from "@/components/layout/role-provider";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/table";
import { PRODUCT_NAME } from "@/lib/brand";
import type { UserRole } from "@/lib/types";

// Spec 3.3 items 3 and 6 (block 3 item 4): the Employees page's join-link and pending-approval panels. They only
// call the existing APIs: /api/join-links (GET, POST; Admin only), /api/join-links/[id] (DELETE),
// /api/members/[id]/approve and /api/members/[id]/deny (Admin or Manager; rule 2 is checked by the server).

type PendingMember = { id: string; fullName: string; email: string; role: UserRole; status?: "PENDING" | "ACTIVE" | "REMOVED" };
type JoinLinkRow = { id: string; role: UserRole; requiresApproval: boolean; expiresAt: string; maxUses: number | null; useCount: number; revokedAt: string | null };

const JOIN_LINK_ROLES: UserRole[] = ["FIELD", "MECHANIC", "OFFICE"];
const APPROVE_ROLES: Record<string, UserRole[]> = { ADMIN: ["ADMIN", "MANAGER", "OFFICE", "MECHANIC", "FIELD"], MANAGER: ["OFFICE", "MECHANIC", "FIELD"] };
const BUTTON = "rounded-md border px-2 py-1 text-xs font-semibold disabled:opacity-50";
const FIELD = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm text-ink-800";
const roleLabel = (role: string) => role.charAt(0) + role.slice(1).toLowerCase();

async function call(url: string, init: RequestInit) {
  const response = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const payload = await response.json().catch(() => null);
  return { ok: response.ok, payload, message: (payload?.message as string | undefined) || "Something went wrong. Try again." };
}

function Feedback({ error, notice }: { error: string | null; notice: string | null }) {
  if (error) return <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>;
  if (notice) return <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>;
  return null;
}

/** A link shown once with a Copy button (invite, join and password-reset links; only the hash is stored, so it cannot be shown again). */
export function ShownOnceLink({ url, heading = "Copy this link now. It is shown only once.", testId = "shown-once-link" }: { url: string; heading?: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p className="font-semibold">{heading}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="break-all rounded bg-white px-2 py-1 text-xs" data-testid={testId}>{url}</code>
        <button type="button" className={`${BUTTON} border-amber-300 text-amber-900 hover:bg-amber-100`} onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true))}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

type OpenInviteRow = { id: string; email: string; role: UserRole; expiresAt: string; createdAt: string };

/**
 * Open email invites (Admin or Manager). Nothing is mailed yet (Resend is deferred), so the person gets their link from you:
 * "New link" replaces the open invite for that address with a fresh one and shows its link once (the old link stops working);
 * "Revoke" ends it. The server applies rule 2 to both.
 */
export function OpenInvitesPanel() {
  const [invites, setInvites] = useState<OpenInviteRow[]>([]);
  const [shown, setShown] = useState<{ email: string; url: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await call("/api/invites", { method: "GET", cache: "no-store" });
    if (result.ok) setInvites(result.payload?.data ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function newLink(invite: OpenInviteRow) {
    setBusy(invite.id);
    setError(null);
    setNotice(null);
    setShown(null);
    const result = await call("/api/invites", { method: "POST", body: JSON.stringify({ email: invite.email, role: invite.role }) });
    setBusy(null);
    if (!result.ok) return setError(result.message);
    if (!result.payload?.linkPath) return setNotice("This invite was made by someone with more access, so its link cannot be replaced from here.");
    setShown({ email: invite.email, url: `${window.location.origin}${result.payload.linkPath}` });
    await load();
  }

  async function revoke(invite: OpenInviteRow) {
    if (!window.confirm(`Revoke the invite for ${invite.email}?`)) return;
    setError(null);
    setNotice(null);
    setShown(null);
    const result = await call("/api/invites", { method: "DELETE", body: JSON.stringify({ inviteId: invite.id }) });
    if (!result.ok) return setError(result.message);
    setNotice("Invite revoked.");
    await load();
  }

  return (
    <Card title="Open invites" subtitle={`Send each person the link yourself. It is also what confirms their email address in ${PRODUCT_NAME}.`}>
      <Feedback error={error} notice={notice} />
      {shown ? <ShownOnceLink url={shown.url} heading={`New link for ${shown.email}. Copy it now; it is shown only once.`} testId="open-invite-link" /> : null}
      <div className={shown ? "mt-4" : ""}>
        {invites.length === 0 ? (
          <p className="text-sm text-ink-600">No open invites. Use Invite employee to make one.</p>
        ) : (
          <DataTable
            columns={["Email", "Role", "Expires", "Actions"]}
            rows={invites.map((invite) => [
              invite.email,
              roleLabel(invite.role),
              new Date(invite.expiresAt).toLocaleDateString(),
              <div key={`invite-${invite.id}`} className="flex gap-2">
                <button type="button" disabled={busy === invite.id} className={`${BUTTON} border-brand-300 text-brand-800 hover:bg-brand-50`} onClick={() => void newLink(invite)}>New link</button>
                <button type="button" className={`${BUTTON} border-red-200 text-red-700 hover:bg-red-50`} onClick={() => void revoke(invite)}>Revoke</button>
              </div>
            ])}
          />
        )}
      </div>
    </Card>
  );
}

/** Pending approvals: people who used a join link that needs approval. Approve (with the final role) or deny. */
export function PendingApprovalsPanel({ employees, onChanged }: { employees: PendingMember[]; onChanged: () => Promise<void> | void }) {
  const { role } = useRole();
  const pending = employees.filter((employee) => employee.status === "PENDING");
  const [roles, setRoles] = useState<Record<string, UserRole>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const offered = (requested: UserRole) => {
    const list = APPROVE_ROLES[role ?? ""] ?? [];
    return list.includes(requested) ? list : [requested, ...list];
  };

  async function act(member: PendingMember, action: "approve" | "deny") {
    if (action === "deny" && !window.confirm(`Deny ${member.fullName}'s request to join?`)) return;
    setBusy(member.id);
    setError(null);
    setNotice(null);
    const body = action === "approve" ? { role: roles[member.id] ?? member.role } : {};
    const result = await call(`/api/members/${member.id}/${action}`, { method: "POST", body: JSON.stringify(body) });
    setBusy(null);
    if (!result.ok) return setError(result.message);
    setNotice(action === "approve" ? `${member.fullName} can now use ${PRODUCT_NAME} in this company.` : `${member.fullName}'s request was denied.`);
    await onChanged();
  }

  return (
    <Card title="Pending approvals" subtitle="People who joined with a link that needs approval.">
      <Feedback error={error} notice={notice} />
      {pending.length === 0 ? (
        <p className="text-sm text-ink-600">Nobody is waiting for approval.</p>
      ) : (
        <DataTable
          columns={["Name", "Email", "Role", "Actions"]}
          rows={pending.map((member) => [
            member.fullName,
            member.email,
            <select
              key={`role-${member.id}`}
              aria-label={`Role for ${member.fullName}`}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs"
              value={roles[member.id] ?? member.role}
              onChange={(event) => setRoles((current) => ({ ...current, [member.id]: event.target.value as UserRole }))}
            >
              {offered(member.role).map((option) => <option key={option} value={option}>{roleLabel(option)}</option>)}
            </select>,
            <div key={`actions-${member.id}`} className="flex gap-2">
              <button type="button" disabled={busy === member.id} className={`${BUTTON} border-emerald-200 text-emerald-800 hover:bg-emerald-50`} onClick={() => void act(member, "approve")}>Approve</button>
              <button type="button" disabled={busy === member.id} className={`${BUTTON} border-red-200 text-red-700 hover:bg-red-50`} onClick={() => void act(member, "deny")}>Deny</button>
            </div>
          ])}
        />
      )}
    </Card>
  );
}

function linkState(link: JoinLinkRow, now: number) {
  if (link.revokedAt) return "Revoked";
  if (new Date(link.expiresAt).getTime() <= now) return "Expired";
  if (link.maxUses !== null && link.useCount >= link.maxUses) return "Used up";
  return "Active";
}

/** Join links (Admin only): create one, see the link once, list and revoke. No QR code (no encoder dependency). */
export function JoinLinksPanel() {
  const { role } = useRole();
  const isAdmin = role === "ADMIN";
  const [links, setLinks] = useState<JoinLinkRow[]>([]);
  const [form, setForm] = useState({ role: "FIELD" as UserRole, requiresApproval: true, expiresInDays: "7", maxUses: "" });
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await call("/api/join-links", { method: "GET", cache: "no-store" });
    if (result.ok) setLinks(result.payload?.data ?? []);
  }, []);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  if (!isAdmin) return null;

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setCreated(null);
    const body = {
      role: form.role,
      requiresApproval: form.requiresApproval,
      expiresInDays: Number(form.expiresInDays),
      maxUses: form.maxUses.trim() === "" ? null : Number(form.maxUses)
    };
    const result = await call("/api/join-links", { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setCreated(`${window.location.origin}${result.payload.data.path}`);
    await load();
  }

  async function revoke(link: JoinLinkRow) {
    if (!window.confirm("Revoke this join link? Nobody else can join with it.")) return;
    setError(null);
    setNotice(null);
    const result = await call(`/api/join-links/${link.id}`, { method: "DELETE" });
    if (!result.ok) return setError(result.message);
    setNotice("Join link revoked.");
    await load();
  }

  const now = Date.now();
  return (
    <Card title="Join links" subtitle="Share one link with a crew instead of inviting each person.">
      <Feedback error={error} notice={notice} />
      <p className="mb-3 flex items-center gap-2 text-sm text-ink-600">
        <AppIcon size={16} />
        People who open the link sign in or create a {PRODUCT_NAME} account, then join this company.
      </p>
      <form onSubmit={create} className="grid gap-3 md:grid-cols-5 md:items-end">
        <label className="text-sm text-ink-700">
          Role
          <select className={FIELD} value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as UserRole })}>
            {JOIN_LINK_ROLES.map((option) => <option key={option} value={option}>{roleLabel(option)}</option>)}
          </select>
        </label>
        <label className="text-sm text-ink-700">
          Expires after (days)
          <input className={FIELD} type="number" min={1} max={14} required value={form.expiresInDays} onChange={(event) => setForm({ ...form, expiresInDays: event.target.value })} />
        </label>
        <label className="text-sm text-ink-700">
          Maximum uses
          <input className={FIELD} type="number" min={1} placeholder="No limit" value={form.maxUses} onChange={(event) => setForm({ ...form, maxUses: event.target.value })} />
        </label>
        <label className="flex items-center gap-2 text-sm text-ink-700 md:pb-2">
          <input type="checkbox" checked={form.requiresApproval} onChange={(event) => setForm({ ...form, requiresApproval: event.target.checked })} />
          Needs approval
        </label>
        <button type="submit" disabled={busy} className="rounded-lg border border-brand-300 bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-100 disabled:opacity-50">
          {busy ? "Creating..." : "Create join link"}
        </button>
      </form>
      {created ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-semibold">Copy this link now. It is shown only once.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-white px-2 py-1 text-xs" data-testid="join-link-url">{created}</code>
            <button type="button" className={`${BUTTON} border-amber-300 text-amber-900 hover:bg-amber-100`} onClick={() => void navigator.clipboard?.writeText(created).then(() => setNotice("Link copied."))}>Copy</button>
          </div>
        </div>
      ) : null}
      <div className="mt-4">
        {links.length === 0 ? (
          <p className="text-sm text-ink-600">No join links yet.</p>
        ) : (
          <DataTable
            columns={["Role", "Approval", "Uses", "Expires", "Status", "Actions"]}
            rows={links.map((link) => {
              const state = linkState(link, now);
              return [
                roleLabel(link.role),
                link.requiresApproval ? "Needs approval" : "Joins directly",
                link.maxUses === null ? `${link.useCount}` : `${link.useCount} of ${link.maxUses}`,
                new Date(link.expiresAt).toLocaleDateString(),
                state,
                state === "Revoked" ? "-" : (
                  <button key={`revoke-${link.id}`} type="button" className={`${BUTTON} border-red-200 text-red-700 hover:bg-red-50`} onClick={() => void revoke(link)}>Revoke</button>
                )
              ];
            })}
          />
        )}
      </div>
    </Card>
  );
}
