import { NextResponse, type NextRequest } from "next/server";

import { API_REQUEST_TOO_LARGE_MESSAGE, apiRequestTooLarge, bodyStreamTooLarge, needsBodyCount } from "@/lib/api-body-limit";
import { getAllowedHomeHref } from "@/lib/auth/landing";
import { CROSS_SITE_MESSAGE, sameSiteRequest } from "@/lib/auth/origin-check";
import { canAccess } from "@/lib/auth/permissions";
import { getPermissionForPath } from "@/lib/auth/route-permissions";
import { CHOOSE_COMPANY_PAGE, PROTECTED_PAGE_HEADER, SESSION_COOKIE_NAME, VERIFY_EMAIL_PAGE } from "@/lib/auth/session-config";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { verifyEdgeAnyToken } from "@/lib/auth/session-edge";

// Spec 3.2: public or limited pages. They load their own state through /api/auth/* and /api/account/*, whose route
// guards check the session against the database (the middleware is a signature/typ/expiry gate, not a control).
const publicPaths = ["/login", "/signup", "/verify-email", "/forgot-password", "/reset-password", "/invite", "/join", "/choose-company", "/unauthorized"];

function isPublicPath(pathname: string) {
  return publicPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

// Pages that handle a secret token (Sentinel B2-09, S3): never send anything on as a Referer to images, links or
// fonts. New links carry the token in the fragment (/invite#token=...); the old path shape is still covered.
const tokenPages = ["/reset-password", "/invite", "/join"];

function isTokenPage(pathname: string) {
  return tokenPages.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

function normalizeAuthPath(pathname: string) {
  const match = pathname.match(/^\/(login|unauthorized|workspace-launch)\.+(?=\/|$)/i);
  if (!match) {
    return null;
  }
  const normalized = pathname.replace(
    /^\/(login|unauthorized|workspace-launch)\.+(?=\/|$)/i,
    `/${match[1]!.toLowerCase()}`
  );
  return normalized === pathname ? null : normalized;
}

function isPublicAsset(pathname: string) {
  return (
    ["/offline-drilling.html", "/offline-drilling.js", "/offline-drilling.css", "/offline-drilling-sw.js", "/offline-drilling.webmanifest", "/offline-drilling-icon.svg",
      "/drilling-shift-log.mjs", "/offline-drilling-shift-ui.mjs", "/offline-safety.mjs"].includes(pathname) ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon.ico") ||
    // Brand icons and the web app manifest (brand assets only; they must load on the sign-in page).
    ["/icon.svg", "/apple-icon.png", "/manifest.webmanifest"].includes(pathname) ||
    pathname.startsWith("/brand/") ||
    pathname.startsWith("/images") ||
    pathname.startsWith("/public")
  );
}

/** Pass the request on; marks protected page requests for the layout's DB session check and drops any client copy. */
function pass(request: NextRequest, protectedPath: string | null) {
  const headers = new Headers(request.headers);
  headers.delete(PROTECTED_PAGE_HEADER);
  if (protectedPath) headers.set(PROTECTED_PAGE_HEADER, protectedPath);
  return NextResponse.next({ request: { headers } });
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApiRoute = pathname.startsWith("/api/");
  const normalizedAuthPath = normalizeAuthPath(pathname);

  // Sentinel N6, widened by the security audit (Batch B #3): every API write must come from this site.
  if (!sameSiteRequest({
    method: request.method, pathname, origin: request.headers.get("origin"), secFetchSite: request.headers.get("sec-fetch-site"),
    host: request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host")
  })) {
    return NextResponse.json({ message: CROSS_SITE_MESSAGE }, { status: 403 });
  }

  // Block 7 (Sentinel optional): small JSON everywhere except the four receipt upload routes (src/lib/api-body-limit.ts).
  if (
    isApiRoute &&
    (apiRequestTooLarge(pathname, request.headers.get("content-length")) ||
      // Block 8 (Scout N2): a body with no Content-Length (chunked) is counted on a copy of the stream.
      (needsBodyCount(pathname, request.method, request.headers.get("content-length")) && request.body !== null && (await bodyStreamTooLarge(request.clone().body))))
  ) {
    return NextResponse.json({ message: API_REQUEST_TOO_LARGE_MESSAGE }, { status: 413 });
  }

  if (normalizedAuthPath) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = normalizedAuthPath;
    return NextResponse.redirect(redirectUrl);
  }

  if (isPublicAsset(pathname) || isPublicPath(pathname)) {
    const response = pass(request, null);
    if (isTokenPage(pathname)) response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }

  if (pathname.startsWith("/api/auth/") || pathname.startsWith("/api/account/") || pathname === "/api/invites/accept" || pathname === "/api/join/accept" || pathname === "/api/companies") {
    return pass(request, null); // checked in the route (requireAccountApiSession / requireSignedInAccount)
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    if (isApiRoute) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  let session = null;
  try {
    session = await verifyEdgeAnyToken(token);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      const message = "Server auth configuration error: missing AUTH_SECRET.";
      return isApiRoute
        ? NextResponse.json({ message }, { status: 500 })
        : new NextResponse(message, { status: 500 });
    }
    throw error;
  }

  if (!session) {
    if (isApiRoute) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  if (session.typ === "account") {
    // Signed in without a company (spec 3.2): no tenant API, and pages go to the picker (or email verification).
    if (isApiRoute) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    return NextResponse.redirect(new URL(session.ev ? CHOOSE_COMPANY_PAGE : VERIFY_EMAIL_PAGE, request.url));
  }

  if (!isApiRoute && (pathname.startsWith("/spending/profit") || pathname.startsWith("/spending/expenses"))) {
    const hasFinanceAccess = canAccess(session.role, "finance:view");
    const hasDrillingAccess = canAccess(session.role, "drilling:view");
    if (!hasFinanceAccess && hasDrillingAccess) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/spending";
      redirectUrl.searchParams.set("view", "drilling-reports");
      return NextResponse.redirect(redirectUrl);
    }
  }

  if (isApiRoute) {
    return pass(request, null);
  }

  const requiredPermission = getPermissionForPath(pathname);
  if (requiredPermission && !canAccess(session.role, requiredPermission)) {
    const destination = pathname === "/"
      ? getAllowedHomeHref(session.role, "/unauthorized")
      : "/unauthorized";
    return NextResponse.redirect(new URL(destination, request.url));
  }

  return pass(request, `${pathname}${search}`);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
