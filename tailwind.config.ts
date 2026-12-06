import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        // Redesign A rework (Jason, 5 Dec 2026: the approved mockups are the spec): the brand scale is the mockup accent, Apple blue
        // #0071E3 (round1/src/clear.css --accent), so every brand-* class (buttons, chips, rings) is the mockup blue. 50 = --accent-soft.
        brand: {
          50: "#e8f1fc",
          100: "#d4e6fb",
          200: "#a9cdf6",
          300: "#7db7f2",
          400: "#4f9bea",
          500: "#2a85e6",
          600: "#0071e3",
          700: "#0071e3",
          800: "#0062c4",
          900: "#00519f"
        },
        // Links and focus rings use the same blue.
        link: "#0071e3",
        clear: {
          page: "#f5f5f7",
          card: "#ffffff",
          text: "#1d1d1f",
          muted: "#6e6e73",
          hairline: "#d2d2d7",
          good: "#34c759",
          warn: "#ff9f0a",
          bad: "#ff3b30"
        },
        ink: {
          900: "#1d1d1f",
          800: "#2c2c2e",
          700: "#48484a",
          600: "#6e6e73"
        },
        accent: {
          sand: "#f5f1e7",
          teal: "#0f766e",
          amber: "#f59e0b",
          red: "#dc2626"
        }
      },
      boxShadow: {
        card: "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.06)"
      },
      borderRadius: {
        xl: "1rem",
        "2xl": "1.25rem",
        card: "1.125rem"
      },
      fontFamily: {
        sans: ["var(--font-outfit)", "system-ui", "sans-serif"],
        display: ["var(--font-outfit)", "system-ui", "sans-serif"]
      },
      backgroundImage: {
        "app-gradient": "linear-gradient(#f5f5f7, #f5f5f7)"
      }
    }
  },
  plugins: []
};

export default config;
