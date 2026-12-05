"use client";

// Edit company details after creation (Frankie, Dec 5). Admin only — this panel sits on /settings behind
// settings:manage. Loads and saves through /api/company-setup/profile (session company only).
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { COMPANY_COUNTRY_OPTIONS, COMPANY_CURRENCIES, DEFAULT_COMPANY_TIMEZONE, type CompanyProfile } from "@/lib/company-setup/profile";

const inputClass = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none ring-brand-300 focus:ring";
const TIMEZONES = ["Africa/Dar_es_Salaam", "Africa/Nairobi", "Africa/Kampala", "Africa/Kigali", "Africa/Lusaka", "Africa/Johannesburg", "UTC"];

type Form = { name: string; country: string; defaultCurrency: string; timezone: string; registrationNumber: string; tin: string };

const empty = (profile: CompanyProfile | null, name = ""): Form => ({
  name,
  country: profile?.country ?? "TZ",
  defaultCurrency: profile?.defaultCurrency ?? "TZS",
  timezone: profile?.timezone ?? DEFAULT_COMPANY_TIMEZONE,
  registrationNumber: profile?.registrationNumber ?? "",
  tin: profile?.tin ?? ""
});

export function CompanyProfilePanel() {
  const [form, setForm] = useState<Form>(empty(null));
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/company-setup/profile", { credentials: "include", cache: "no-store" }).catch(() => null);
    if (!response?.ok) return;
    const payload = (await response.json()) as { data: { name: string; code: string; profile: CompanyProfile | null } };
    setForm(empty(payload.data.profile, payload.data.name));
    setCode(payload.data.code);
    setLoaded(true);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const set = (key: keyof Form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage("");
    setSaved(false);
    try {
      const response = await fetch("/api/company-setup/profile", {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrors(payload.errors ?? {});
        setMessage(payload.message || "The company details could not be saved.");
        return;
      }
      const data = payload.data as { name: string; code: string; profile: CompanyProfile };
      setForm(empty(data.profile, data.name));
      setCode(data.code);
      setSaved(true);
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof Form, label: string, input: ReactNode) => (
    <label className="block text-sm text-ink-700">
      {label}
      {input}
      {errors[key] && <span className="mt-1 block text-xs text-red-700">{errors[key]}</span>}
    </label>
  );

  if (!loaded) return null;

  return (
    <Card title="Company details" subtitle={code ? `Company code ${code} cannot be changed here.` : "Name, country, currency and time zone."}>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
        <div className="sm:col-span-2">
          {field("name", "Company name", <input required value={form.name} onChange={(e) => set("name")(e.target.value)} className={inputClass} maxLength={120} />)}
        </div>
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
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">
            {busy ? "Saving..." : "Save company details"}
          </button>
          {saved && <p className="text-sm text-green-700">Saved.</p>}
          {message && <p className="text-sm text-red-700">{message}</p>}
        </div>
      </form>
    </Card>
  );
}
