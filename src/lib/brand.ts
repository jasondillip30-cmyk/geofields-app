// Product brand (brand/BRAND-GUIDELINES.md, v0.1; Jason approved the assets, Dec 3, 2026). Gevro is the software
// product; GeoFields is a company (tenant #1, code `geofields`) and stays tenant data. Every product-name string and
// brand asset path in the UI comes from here, so a later name change is one config edit plus an asset swap.
// Asset files are byte copies of brand/assets (checked by scripts/test-brand.ts against SHA256SUMS).
export const BRAND = {
  name: "Gevro",
  tagline: "Intelligence beneath the surface.",
  description: "Intelligence beneath the surface. Gevro is a technology platform for mining, drilling and mineral exploration.",
  themeColor: "#000000",
  /** Legal entity for documents (open decision D4). */
  legalName: null as string | null,
  assets: {
    wordmarkBlack: "/brand/gevro-wordmark-black.svg",
    wordmarkWhite: "/brand/gevro-wordmark-white.svg",
    lockupBlack: "/brand/gevro-lockup-tagline-black.svg",
    lockupWhite: "/brand/gevro-lockup-tagline-white.svg",
    appIcon: "/brand/gevro-app-icon.svg",
    monogram: "/brand/gevro-monogram-g.svg",
    icon192: "/brand/icon-192.png",
    icon512: "/brand/icon-512.png",
    iconMaskable512: "/brand/icon-maskable-512.png",
    appleTouchIcon: "/brand/apple-touch-icon.png"
  },
  /** Wordmark artwork aspect ratio (width : height), from the SVG viewBox 1000 x 273.99. */
  wordmarkAspect: 1000 / 273.99
} as const;

// Product name for user-facing text. New UI text uses this constant, never a hard-coded name.
export const PRODUCT_NAME = "GeoFields";
