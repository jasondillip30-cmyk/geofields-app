"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";

import { ShownOnceLink } from "@/components/employees/member-access-panels";
import { AccessGate } from "@/components/layout/access-gate";
import { PRODUCT_NAME } from "@/lib/brand";
import { Card } from "@/components/ui/card";
import { isSafetyReviewerEligible } from "@/lib/safety-incident-policy";
import type { UserRole } from "@/lib/types";

interface Employee {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  phone: string | null;
  title: string | null;
  profileImageUrl: string | null;
  currentAssignment: string | null;
  isActive: boolean;
  isSafetyReviewer: boolean;
}

const emptyForm = {
  id: "",
  fullName: "",
  email: "",
  role: "FIELD",
  phone: "",
  title: "",
  profileImageUrl: "",
  currentAssignment: "",
  isActive: true,
  isSafetyReviewer: false
};

export default function EmployeeSetupPage() {
  return (
    <Suspense fallback={<EmployeeSetupFallback />}>
      <EmployeeSetupPageContent />
    </Suspense>
  );
}

function EmployeeSetupPageContent() {
  const searchParams = useSearchParams();
  const queryEmployeeId = searchParams.get("employeeId")?.trim() || "";

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bore (block 4): inviting someone who is already a member links to their row instead.
  const [memberRowId, setMemberRowId] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<{ email: string; url: string } | null>(null);
  const [hydratedEmployeeId, setHydratedEmployeeId] = useState("");

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/employees", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      setEmployees(Array.isArray(payload?.data) ? payload.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  useEffect(() => {
    if (!queryEmployeeId) {
      if (hydratedEmployeeId) {
        setHydratedEmployeeId("");
      }
      return;
    }
    if (queryEmployeeId === hydratedEmployeeId) {
      return;
    }

    const match = employees.find((employee) => employee.id === queryEmployeeId);
    if (!match) {
      if (!loading) {
        setError("Employee was not found for editing.");
      }
      return;
    }

    setForm({
      id: match.id,
      fullName: match.fullName,
      email: match.email,
      role: match.role,
      phone: match.phone || "",
      title: match.title || "",
      profileImageUrl: match.profileImageUrl || "",
      currentAssignment: match.currentAssignment || "",
      isActive: match.isActive,
      isSafetyReviewer: match.isSafetyReviewer
    });
    setNotice(`Editing employee: ${match.fullName}`);
    setError(null);
    setHydratedEmployeeId(queryEmployeeId);
  }, [employees, hydratedEmployeeId, loading, queryEmployeeId]);

  async function saveEmployee(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setMemberRowId(null);
    setNotice(null);
    setInviteUrl(null);

    try {
      const isUpdate = Boolean(form.id);
      const endpoint = isUpdate ? `/api/employees/${form.id}` : "/api/employees";
      const method = isUpdate ? "PUT" : "POST";

      // Spec 3.3: a new person is invited (they choose their own password when they accept); an edit never sends
      // the email or a password.
      const { email, ...profile } = form;
      const response = await fetch(endpoint, {
        method,
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(isUpdate ? profile : { email, role: form.role })
      });

      if (!response.ok) {
        const payload = await response.json().catch(() => ({ message: "Failed to save employee." }));
        setError(payload.message || "Failed to save employee.");
        if (response.status === 409 && payload.code === "ALREADY_MEMBER" && typeof payload.employeeId === "string") setMemberRowId(payload.employeeId);
        return;
      }

      // Wave 1 (plan 9, Resend deferred): nothing is mailed; an invite answers with its link, shown once, for you to send to the person.
      const created = isUpdate ? null : await response.clone().json().catch(() => null);
      setForm(emptyForm);
      setHydratedEmployeeId("");
      await loadEmployees();
      if (!isUpdate && created?.linkPath) {
        setInviteUrl({ email: form.email, url: `${window.location.origin}${created.linkPath}` });
        setNotice(created.emailSent === false
          ? `Email not sent. Copy the link instead. Send it to them; they join ${PRODUCT_NAME} with it.`
          : `Invite link created. Copy this link and send it to them; they join ${PRODUCT_NAME} with it.`);
      } else {
        setNotice(isUpdate ? "Employee updated successfully." : "This address already has an open invite from someone with more access. Ask them, or revoke it first.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <AccessGate denyBehavior="redirect" permission="employees:manage">
      <div className="gf-page-stack">
        <section className="flex items-center justify-between">
          <h1 className="text-xl font-semibold text-ink-900">{form.id ? "Edit Employee" : "Invite Employee"}</h1>
          <Link
            href="/employees"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-ink-700 hover:bg-slate-50"
          >
            Back to Employees
          </Link>
        </section>

        <Card title={form.id ? "Edit Employee" : "Invite Employee"}>
          {loading ? <p className="text-sm text-ink-600">Loading employee setup...</p> : null}

          {error ? (
            <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
              {error}
              {memberRowId ? (
                <>
                  {" "}
                  <Link className="font-medium underline" href={`/employees/setup?employeeId=${encodeURIComponent(memberRowId)}`} onClick={() => { setError(null); setMemberRowId(null); }}>
                    Open their Employees row
                  </Link>
                </>
              ) : null}
            </p>
          ) : null}
          {notice ? (
            <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {notice}
            </p>
          ) : null}

          {inviteUrl ? <ShownOnceLink url={inviteUrl.url} heading={`Invite link for ${inviteUrl.email}. Copy this link and send it to them; it is shown only once.`} testId="invite-link-url" /> : null}

          <form onSubmit={saveEmployee} className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {/* Inviting: email and role only; the person adds their name and password when they accept. Editing: the
                email is the person's own sign-in address and is not changed here, and there is no password field. */}
            {form.id ? (
              <Input
                label="Full Name"
                value={form.fullName}
                onChange={(value) => setForm((current) => ({ ...current, fullName: value }))}
                required
              />
            ) : null}
            <Input
              label="Email"
              type="email"
              value={form.email}
              onChange={(value) => setForm((current) => ({ ...current, email: value }))}
              required
              readOnly={Boolean(form.id)}
            />
            <Select
              label="Role"
              value={form.role}
              onChange={(role) => setForm((current) => ({
                ...current, role,
                isSafetyReviewer: current.isSafetyReviewer && isSafetyReviewerEligible(role, current.isActive)
              }))}
              options={[
                { value: "ADMIN", label: "Admin" },
                { value: "MANAGER", label: "Manager" },
                { value: "OFFICE", label: "Office" },
                { value: "MECHANIC", label: "Mechanic" },
                { value: "FIELD", label: "Field crew" },
                { value: "STAFF", label: "Staff" }
              ]}
            />
            {form.id ? (<>
            <Input
              label="Phone"
              value={form.phone}
              onChange={(value) => setForm((current) => ({ ...current, phone: value }))}
            />
            <Input
              label="Job Title / Specialization"
              value={form.title}
              onChange={(value) => setForm((current) => ({ ...current, title: value }))}
            />
            <Input
              label="Current Assignment"
              value={form.currentAssignment}
              onChange={(value) => setForm((current) => ({ ...current, currentAssignment: value }))}
            />
            <Input
              label="Profile Photo URL"
              value={form.profileImageUrl}
              onChange={(value) => setForm((current) => ({ ...current, profileImageUrl: value }))}
            />
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(event) => {
                  const isActive = event.target.checked;
                  setForm((current) => ({ ...current, isActive, isSafetyReviewer: isActive && current.isSafetyReviewer }));
                }}
              />
              Active account
            </label>
            <div className="rounded-lg border border-slate-200 p-3 md:col-span-2 lg:col-span-3">
              <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-ink-900">
                <input type="checkbox" checked={form.isSafetyReviewer} disabled={!isSafetyReviewerEligible(form.role, form.isActive)}
                  onChange={(event) => {
                    const isSafetyReviewer = event.target.checked;
                    setForm((current) => ({ ...current, isSafetyReviewer }));
                  }} />
                Safety reviewer
              </label>
              <p className="text-sm text-ink-700">For active Managers and Admins only. This grants access to private incident reports and lets the employee verify fixes and close cases.</p>
            </div>
            </>) : (
              <p className="text-sm text-ink-700 md:col-span-2 lg:col-span-3">
                You get a link to copy and send to them yourself; nothing is emailed. Profile details and safety reviewer access are set after they join {PRODUCT_NAME}.
              </p>
            )}
            <div className="flex gap-2 lg:col-span-3">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60"
              >
                {saving ? "Saving..." : form.id ? "Update Employee" : "Create invite link"}
              </button>
              {form.id ? (
                <button
                  type="button"
                  onClick={() => {
                    setForm(emptyForm);
                    setHydratedEmployeeId("");
                    setNotice(null);
                    setError(null);
                  }}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-ink-700 hover:bg-slate-50"
                >
                  Cancel Edit
                </button>
              ) : null}
            </div>
          </form>
        </Card>
      </div>
    </AccessGate>
  );
}

function EmployeeSetupFallback() {
  return (
    <AccessGate permission="employees:manage">
      <div className="gf-page-stack">
        <Card title="Invite Employee">
          <p className="text-sm text-ink-600">Loading employee setup...</p>
        </Card>
      </div>
    </AccessGate>
  );
}

function Input({
  label,
  value,
  onChange,
  type = "text",
  required = false,
  readOnly = false
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  required?: boolean;
  readOnly?: boolean;
}) {
  return (
    <label className="text-sm text-ink-700">
      <span className="mb-1 block">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        readOnly={readOnly}
        className="w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 read-only:bg-slate-50 focus:ring"
      />
    </label>
  );
}

function Select({
  label,
  value,
  onChange,
  options
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="text-sm text-ink-700">
      <span className="mb-1 block">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-lg border border-slate-200 px-3 py-2"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
