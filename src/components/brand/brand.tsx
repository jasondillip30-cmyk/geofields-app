import Image from "next/image";

import { BRAND } from "@/lib/brand";

// The one place the product brand is drawn (brand guidelines sections 2-4). The wordmark is always the approved
// SVG artwork, never retyped text; black on light surfaces, white on dark; never narrower than 64 px; never placed
// in one lockup with a tenant name (the tenant name is separate text from data).
const MIN_WORDMARK_WIDTH = 64;

type Tone = "black" | "white";

export function Wordmark({ width = 112, tone = "black", className }: { width?: number; tone?: Tone; className?: string }) {
  const w = Math.max(MIN_WORDMARK_WIDTH, Math.round(width));
  return (
    <Image
      src={tone === "white" ? BRAND.assets.wordmarkWhite : BRAND.assets.wordmarkBlack}
      alt={BRAND.name}
      width={w}
      height={Math.round(w / BRAND.wordmarkAspect)}
      className={className}
      unoptimized
      priority
    />
  );
}

/** App icon; below 48 px the monogram "G" (as the favicon does), since the full icon's detail does not survive. */
export function AppIcon({ size = 32, className }: { size?: number; className?: string }) {
  const src = size < 48 ? BRAND.assets.monogram : BRAND.assets.appIcon;
  return <Image src={src} alt="" aria-hidden width={size} height={size} className={className} unoptimized />;
}

export function Tagline({ className }: { className?: string }) {
  return <p className={className}>{BRAND.tagline}</p>;
}

/** Header for the signed-out screens (sign-in, sign-up, verify, choose company): wordmark, then the tagline. */
export function AuthBrandHeader() {
  return (
    // Bore 3: centred on the signed-out screens (guidelines section 9).
    <div className="mb-5 flex flex-col items-center text-center">
      <Wordmark width={120} />
      {/* Bore 4: 0.5X of the 120 px wordmark is 16 px from the mark's ink to the tagline (13 px + the line's leading). */}
      <Tagline className="mt-[13px] text-xs text-ink-500" />
    </div>
  );
}
