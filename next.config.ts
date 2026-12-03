import type { NextConfig } from "next";

import { assertPreviewNotOnProdDatabase } from "./src/lib/prod-db-guard";
import { RECEIPT_BODY_CAP_BYTES } from "./src/lib/receipt-upload-constants";

assertPreviewNotOnProdDatabase();

// Sentinel security-checklist audit, Batch A: baseline security headers on every route. X-Frame-Options DENY is the
// enforced clickjacking guard (frame-ancestors in a Report-Only policy is not enforced by browsers). The CSP starts
// as Report-Only (violations show in the browser console) until it is tuned for Next's inline scripts.
// Camera stays allowed for this site (QR scanner), geolocation for field work; microphone and the rest are off.
export const PERMISSIONS_POLICY = [
  "camera=(self)", "geolocation=(self)", "microphone=()", "payment=()", "usb=()", "serial=()", "bluetooth=()", "hid=()",
  "midi=()", "magnetometer=()", "gyroscope=()", "accelerometer=()", "display-capture=()", "interest-cohort=()"
].join(", ");
export const CSP_REPORT_ONLY = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self' data:", "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self' blob:", "manifest-src 'self'",
  "frame-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
].join("; ");
// Sentinel should-fix: the three directives that cannot break Next's inline scripts or styles are ENFORCED now
// (no framing, no plugins, no <base> hijack); everything else stays Report-Only above until it is tuned.
export const CSP_ENFORCED = ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'"].join("; ");
// Token pages keep the stricter no-referrer (middleware sets it too); listed last so it wins over the default.
export const TOKEN_PAGE_SOURCES = ["/reset-password", "/invite", "/invite/:token*", "/join", "/join/:token*"];

export const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
  { key: "Content-Security-Policy", value: CSP_ENFORCED },
  { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }
];

const nextTsconfigPath = process.env.NEXT_TSCONFIG_PATH?.trim() || "tsconfig.next.json";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Scout block-5 F10: Next buffers request bodies only up to this size when a middleware exists (default 10 MB). Block 7: 5 MB, just above a
  // legal receipt request (4 MB file + envelope), so the receipt routes always see an overflow. They enforce 4 MB themselves
  // (src/lib/receipt-upload-request.ts) and answer 413.
  experimental: { middlewareClientMaxBodySize: RECEIPT_BODY_CAP_BYTES },
  distDir: process.env.NEXT_DIST_DIR || ".next",
  typescript: {
    tsconfigPath: nextTsconfigPath
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      ...TOKEN_PAGE_SOURCES.map((source) => ({ source, headers: [{ key: "Referrer-Policy", value: "no-referrer" }] }))
    ];
  },
  async redirects() {
    return [
      {
        source: "/revenue",
        destination: "/spending",
        permanent: false
      },
      {
        source: "/cost-tracking/budget-vs-actual",
        destination: "/spending",
        permanent: false
      },
      {
        source: "/cost-tracking",
        destination: "/spending",
        permanent: false
      },
      {
        source: "/profit",
        destination: "/spending/profit",
        permanent: false
      }
    ];
  }
};

export default nextConfig;
