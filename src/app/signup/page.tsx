"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { AuthBrandHeader } from "@/components/brand/brand";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import { SIGNUP_TOKEN_REQUIRED_MESSAGE } from "@/lib/auth/signup-messages";
import { forgetStoredToken, pendingSignupToken } from "@/lib/auth/token-links";
import { PRODUCT_NAME } from "@/lib/brand";

const INPUT = "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 outline-none ring-brand-300 focus:ring";

// Spec 3.1 signup. The answer is the same "Check your email" for every valid request; the code and link arrive by
// email, and /verify-email takes the code.
export default function SignupPage() {
  const router = useRouter();
  const [form, setForm] = useState({ firstName: "", surname: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Wave 1 (R2): sign-up needs the invite or join token the invite/join page kept in this tab (never in the URL).
  const [link, setLink] = useState<{ kind: "invite" | "join"; token: string } | null | undefined>(undefined);
  useEffect(() => {
    setLink(pendingSignupToken());
  }, []);
  const field = (name: keyof typeof form) => ({
    value: form[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setForm((current) => ({ ...current, [name]: event.target.value }))
  });

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!link) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, kind: link.kind, token: link.token })
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 400 && payload.code === "SIGNUP_TOKEN_INVALID") {
        forgetStoredToken(link.kind);
        setLink(null);
      }
      if (response.status !== 202) return setError(payload.message || "Could not create the account. Please retry.");
      router.push(safeNextPath(payload.next) ?? "/verify-email");
    } catch {
      setError("Could not reach the server. Please retry.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-app-gradient px-4">
      <section className="w-full max-w-md rounded-2xl border border-white/80 bg-white/90 p-6 shadow-card">
        <AuthBrandHeader />
        <h1 className="font-display text-2xl text-ink-900">Create your {PRODUCT_NAME} account</h1>
        <p className="mt-1 text-sm text-ink-600">
          One account for every company you work for. A company Admin adds you to their company after you sign up.
        </p>
        {link === null && (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-ink-800" role="alert" data-testid="signup-needs-link">
            {error || SIGNUP_TOKEN_REQUIRED_MESSAGE}
          </p>
        )}
        <form onSubmit={onSubmit} className={link ? "mt-5 space-y-4" : "hidden"}>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm text-ink-700">
              First name
              <input type="text" autoComplete="given-name" className={INPUT} required maxLength={100} {...field("firstName")} />
            </label>
            <label className="block text-sm text-ink-700">
              Surname
              <input type="text" autoComplete="family-name" className={INPUT} required maxLength={100} {...field("surname")} />
            </label>
          </div>
          <label className="block text-sm text-ink-700">
            Email
            <input type="email" autoComplete="email" className={INPUT} required {...field("email")} />
          </label>
          <label className="block text-sm text-ink-700">
            Password
            <input type="password" autoComplete="new-password" className={INPUT} required minLength={10} {...field("password")} />
            <span className="mt-1 block text-xs text-ink-500">At least 10 characters.</span>
          </label>
          {link && error && <p className="text-sm text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Creating..." : "Create account"}
          </button>
        </form>
        <p className="mt-4 text-sm text-ink-600">
          Already have an account? <Link href="/login" className="text-brand-700 underline">Sign in</Link>
        </p>
      </section>
    </main>
  );
}
