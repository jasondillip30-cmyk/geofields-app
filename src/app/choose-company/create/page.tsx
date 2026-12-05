"use client";

// Self-serve "Create a company" (post-launch item 3, spec 3.6). The details are required (the setup wizard's first
// step cannot be skipped, so it happens here); registration number and TIN are optional. POST /api/companies creates
// the company with you as its first Admin, switches you in, and sends you to the setup wizard (after the
// authenticator setup every Admin needs). Hidden when ENABLE_COMPANY_SIGNUP is off.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { AuthBrandHeader } from "@/components/brand/brand";
import { useRole } from "@/components/layout/role-provider";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { COMPANY_COUNTRY_OPTIONS, COMPANY_CURRENCIES, DEFAULT_COMPANY_TIMEZONE } from "@/lib/company-setup/profile";

const inputClass = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none ring-brand-300 focus:ring";
const TIMEZONES = ["Africa/Dar_es_Salaam", "Africa/Nairobi", "Africa/Kampala", "Africa/Kigali", "Africa/Lusaka", "Africa/Johannesburg", "UTC"];

export default function CreateCompanyPage() {
  const router = useRouter();
  const { refreshSession } = useRole();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [form, setForm] = useState({ name: "", country: "TZ", defaultCurrency: "TZS", timezone: DEFAULT_COMPANY_TIMEZONE, registrationNumber: "", tin: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const response = await fetch("/api/account/memberships", { credentials: "include", cache: "no-store" }).catch(() => null);
      if (response?.status === 401) return router.replace("/login");
      const payload = response?.ok ? ((await response.json()) as { canCreateCompany?: boolean }) : null;
      setAllowed(Boolean(payload?.canCreateCompany));
    })();
  }, [router]);

  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage("");
    try {
      const response = await fetch("/api/companies", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrors(payload.errors ?? {});
        setMessage(payload.message || "The company could not be created.");
        return;
      }
      await refreshSession();
      router.push(safeNextPath(payload.next) ?? "/setup");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof typeof form, label: string, input: ReactNode) => (
    <label className="block text-sm text-ink-700">
      {label}
      {input}
      {errors[key] && <span className="mt-1 block text-xs text-red-700">{errors[key]}</span>}
    </label>
  );

  return (
    <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
        <AuthBrandHeader />
        <h1 className="font-display text-2xl text-ink-900">Create a company</h1>
        {allowed === null && <p className="mt-4 text-sm text-ink-600">Loading...</p>}
        {allowed === false && <p className="mt-4 text-sm text-ink-700">Creating a company is not available for your account right now.</p>}
        {allowed && (
          <form className="mt-4 space-y-3" onSubmit={(e) => void submit(e)}>
            <p className="text-sm text-ink-600">You will be the company&apos;s first Admin. Step 1 of setup: these details are required.</p>
            {field("name", "Company name", <input required value={form.name} onChange={(e) => set("name")(e.target.value)} className={inputClass} maxLength={120} />)}
            {field("country", "Country", (
              <select value={form.country} onChange={(e) => set("country")(e.target.value)} className={inputClass}>
                {COMPANY_COUNTRY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            ))}
            {field("defaultCurrency", "Default currency", (
              <select value={form.defaultCurrency} onChange={(e) => set("defaultCurrency")(e.target.value)} className={inputClass}>
                {COMPANY_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            ))}
            {field("timezone", "Time zone", (
              <select value={form.timezone} onChange={(e) => set("timezone")(e.target.value)} className={inputClass}>
                {TIMEZONES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            ))}
            {field("registrationNumber", "Registration number (optional)", <input value={form.registrationNumber} onChange={(e) => set("registrationNumber")(e.target.value)} className={inputClass} maxLength={64} />)}
            {field("tin", "TIN (optional)", <input value={form.tin} onChange={(e) => set("tin")(e.target.value)} className={inputClass} maxLength={64} />)}
            {message && <p className="text-sm text-red-700">{message}</p>}
            <button type="submit" disabled={busy} className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">
              {busy ? "Creating..." : "Create company"}
            </button>
          </form>
        )}
        <button type="button" onClick={() => router.push("/choose-company")} className="mt-5 w-full text-sm text-ink-600 underline">Back</button>
      </section>
    </main>
  );
}
