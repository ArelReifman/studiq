import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "var(--font-sans)", "serif"],
        brand: ["var(--font-brand)", "var(--font-sans)", "sans-serif"],
      },
      colors: {
        // Indigo accent (Arel's choice from the Bento mockups). The same
        // utility names as before, so every brand-* class takes the new hue.
        brand: {
          50: "#eef0fd",
          100: "#e0e3fb",
          200: "#c6cbf7",
          300: "#a3abf0",
          400: "#7d87e6",
          500: "#6470dd",
          600: "#4f5bd5",
          700: "#4049b8",
          800: "#363d94",
          900: "#2f3576",
        },
        // Neutral system: page ground, quiet fills, text greys (each >= 4.5:1).
        canvas: "#f5f5f7",
        fill: "#f2f2f4",
        ink: {
          DEFAULT: "#1d1d1f",
          2: "#515154",
          3: "#6e6e73",
        },
        // Words in a status colour. The bright status colours stay on dots,
        // rings and bars; text takes these darker inks so it stays readable.
        status: {
          "green-ink": "#17702f",
          "red-ink": "#b3261e",
          "amber-ink": "#8a5100",
        },
      },
      borderColor: {
        hair: "rgba(29, 29, 31, 0.12)",
        "hair-strong": "rgba(29, 29, 31, 0.32)",
      },
      borderRadius: {
        // One radius family: tiles, inner blocks, fields.
        tile: "24px",
        "tile-sm": "16px",
        field: "10px",
      },
      boxShadow: {
        "brand-glow": "0 0 0 4px rgba(79, 91, 213, 0.12)",
        "brand-glow-sm": "0 0 0 3px rgba(79, 91, 213, 0.10)",
        "brand-ring": "0 4px 16px rgba(79, 91, 213, 0.18)",
        "soft": "0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.06)",
        "soft-md": "0 2px 4px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(15, 23, 42, 0.06)",
        "soft-lg": "0 4px 8px rgba(15, 23, 42, 0.04), 0 12px 32px rgba(15, 23, 42, 0.08)",
        // A card at rest is a hairline, no shadow. The lift shows on hover only.
        hair: "0 0 0 1px rgba(29, 29, 31, 0.12)",
        lift: "0 0 0 1px rgba(29, 29, 31, 0.24), 0 12px 24px rgba(29, 29, 31, 0.10)",
      },
      backgroundImage: {
        "brand-gradient": "linear-gradient(135deg, #38bdf8 0%, #6366f1 100%)",
        // The large tile: calm indigo (option 3), white text >= 5:1.
        hero: "linear-gradient(135deg, #4a55c4 0%, #5a64d6 100%)",
      },
      transitionTimingFunction: {
        // tasteskill motion: no overshoot.
        soft: "cubic-bezier(.2, .8, .2, 1)",
        enter: "cubic-bezier(.22, 1, .36, 1)",
      },
      keyframes: {
        "ai-pulse": {
          "0%, 100%": { opacity: "1", transform: "scale(1)" },
          "50%": { opacity: "0.85", transform: "scale(1.05)" },
        },
        rise: {
          from: { opacity: "0", transform: "translateY(18px)" },
          to: { opacity: "1", transform: "none" },
        },
      },
      animation: {
        "ai-pulse": "ai-pulse 2s ease-in-out infinite",
        // The page title and the large tile rise once on load.
        rise: "rise 600ms cubic-bezier(.22, 1, .36, 1) both",
      },
    },
  },
  plugins: [],
};

export default config;
