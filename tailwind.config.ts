import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        // Redesign A "Clear": the old blue brand scale is now the Gevro black accent scale, so every existing brand-* class
        // (buttons, chips, rings) turns black/grey without a per-screen edit. 700 = the action colour #000000.
        brand: {
          50: "#f5f5f7",
          100: "#ececef",
          200: "#d2d2d7",
          300: "#a1a1a6",
          400: "#6e6e73",
          500: "#3a3a3c",
          600: "#1d1d1f",
          700: "#000000",
          800: "#000000",
          900: "#000000"
        },
        // System blue is for links and focus rings only.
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
