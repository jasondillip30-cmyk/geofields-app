import type { MetadataRoute } from "next";

import { BRAND } from "@/lib/brand";

// Main web app manifest (brand guidelines section 11). The offline drilling PWA keeps its own manifest and id.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND.name,
    short_name: BRAND.name,
    description: BRAND.description,
    start_url: "/",
    display: "standalone",
    background_color: BRAND.themeColor,
    theme_color: BRAND.themeColor,
    icons: [
      { src: BRAND.assets.icon192, sizes: "192x192", type: "image/png" },
      { src: BRAND.assets.icon512, sizes: "512x512", type: "image/png" },
      { src: BRAND.assets.iconMaskable512, sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  };
}
