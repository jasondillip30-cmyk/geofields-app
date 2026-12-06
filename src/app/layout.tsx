import type { Metadata, Viewport } from "next";
import { Outfit } from "next/font/google";
import type { ReactNode } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import "@/app/globals.css";
import { RootFrame } from "@/components/layout/root-frame";
import { RoleProvider } from "@/components/layout/role-provider";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { layoutSessionRedirect } from "@/lib/auth/page-gate";
import { PROTECTED_PAGE_HEADER, SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { resolveActiveSessionToken } from "@/lib/auth/active-session";
import { BRAND } from "@/lib/brand";
import type { UserRole } from "@/lib/types";
import { isCompanyPlansEnabled } from "@/lib/feature-flags";
import { isPlatformAdmin } from "@/lib/plans/platform-admin";
import { choosePlanAdminRedirect, companyAccess } from "@/lib/plans/access";
import { loadCompanyPlan } from "@/lib/plans/company-plans";

// Redesign A: Outfit is the one UI font (brand guide; replaces the earlier two-font pairing). Loaded with next/font/google, as before.
const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  display: "swap"
});

// Brand guidelines section 11: default title "Gevro", pages "Page | Gevro"; icons come from src/app/icon.svg,
// favicon.ico and apple-icon.png (Next file conventions); the manifest from src/app/manifest.ts.
export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s | ${BRAND.name}` },
  description: BRAND.description,
  applicationName: BRAND.name
};

export const viewport: Viewport = {
  themeColor: BRAND.themeColor
};

export default async function RootLayout({
  children
}: Readonly<{
  children: ReactNode;
}>) {
  const initialUser = await resolveInitialRoleUser();

  return (
    <html lang="en" className={outfit.variable}>
      {/* Scout F1: Next 15.5 streams metadata tags into <body> on these dynamic pages, where Chrome ignores a
          manifest link, so the main app was not installable. The manifest link is placed in <head> here (same
          /manifest.webmanifest from src/app/manifest.ts; its id and start_url are unchanged). */}
      <head>
        <link rel="manifest" href="/manifest.webmanifest" />
      </head>
      <body suppressHydrationWarning className="antialiased">
        <RoleProvider initialUser={initialUser}>
          <RootFrame>{children}</RootFrame>
        </RoleProvider>
      </body>
    </html>
  );
}

async function resolveInitialRoleUser(): Promise<{
  id: string;
  name: string;
  email: string;
  role: UserRole;
} | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }

  try {
    const active = await resolveActiveSessionToken(token);
    if (active.status !== "active") {
      // A cookie the database no longer accepts: send protected pages to /login (Scout P2 F5); an enrollment-only
      // session (spec 3.1) goes to the authenticator setup page.
      const enrollmentOnly = active.status === "needs_2fa_enrollment";
      const target = layoutSessionRedirect({ hasToken: true, active: false, enrollmentOnly, protectedPath: (await headers()).get(PROTECTED_PAGE_HEADER) });
      if (target) redirect(target);
      return null;
    }
    const session = active.session;
    if (isCompanyPlansEnabled()) {
      const path = (await headers()).get(PROTECTED_PAGE_HEADER) ?? "";
      const row = await loadCompanyPlan(session.companyId);
      const access = companyAccess(row, new Date(), true);
      const target = choosePlanAdminRedirect({
        role: session.role,
        accessKind: access.kind,
        pathname: path,
        isPlatformAdmin: isPlatformAdmin(session.accountId)
      });
      if (target) redirect(target);
    }

    return {
      id: session.userId,
      name: session.name,
      email: session.email,
      role: session.role
    };
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      console.error("[layout] failed to resolve initial role user: missing auth secret");
      return null;
    }
    throw error;
  }
}
