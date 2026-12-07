import plugin from "tailwindcss/plugin";
import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

const hsl = (v: string) => `hsl(var(--${v}) / <alpha-value>)`;

export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    container: {
      center: true,
      padding: "1.5rem",
      screens: { "2xl": "1360px" },
    },
    extend: {
      colors: {
        border: { DEFAULT: hsl("border"), strong: hsl("border-strong") },
        input: hsl("input"),
        ring: hsl("ring"),
        background: hsl("background"),
        foreground: hsl("foreground"),
        sunken: hsl("surface-sunken"),
        primary: {
          DEFAULT: hsl("primary"),
          foreground: hsl("primary-foreground"),
          soft: hsl("primary-soft"),
        },
        secondary: { DEFAULT: hsl("secondary"), foreground: hsl("secondary-foreground") },
        destructive: { DEFAULT: hsl("destructive"), foreground: hsl("destructive-foreground") },
        success: { DEFAULT: hsl("success"), foreground: hsl("success-foreground") },
        warning: { DEFAULT: hsl("warning"), foreground: hsl("warning-foreground") },
        info: { DEFAULT: hsl("info"), foreground: hsl("info-foreground") },
        muted: { DEFAULT: hsl("muted"), foreground: hsl("muted-foreground") },
        accent: { DEFAULT: hsl("accent"), foreground: hsl("accent-foreground") },
        popover: { DEFAULT: hsl("popover"), foreground: hsl("popover-foreground") },
        card: { DEFAULT: hsl("card"), foreground: hsl("card-foreground") },
        sidebar: {
          DEFAULT: hsl("sidebar-background"),
          foreground: hsl("sidebar-foreground"),
          primary: hsl("sidebar-primary"),
          "primary-foreground": hsl("sidebar-primary-foreground"),
          accent: hsl("sidebar-accent"),
          "accent-foreground": hsl("sidebar-accent-foreground"),
          border: hsl("sidebar-border"),
          ring: hsl("sidebar-ring"),
        },
      },
      fontFamily: {
        display: ['"Bricolage Grotesque Variable"', '"IBM Plex Sans"', "system-ui", "sans-serif"],
        sans: ['"IBM Plex Sans"', "system-ui", "-apple-system", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      fontSize: {
        // Role scale anchored at 15px UI text. 12px is the floor: nothing
        // smaller ships (kbd hints and counters only use 2xs).
        "2xs": ["0.75rem", { lineHeight: "1rem" }],
        xs: ["0.8125rem", { lineHeight: "1.2rem" }],
        sm: ["0.9375rem", { lineHeight: "1.45rem" }],
        base: ["1.0625rem", { lineHeight: "1.65rem" }],
        lg: ["1.1875rem", { lineHeight: "1.7rem" }],
        xl: ["1.375rem", { lineHeight: "1.85rem", letterSpacing: "-0.01em" }],
        "2xl": ["1.75rem", { lineHeight: "2.15rem", letterSpacing: "-0.015em" }],
        "3xl": ["2rem", { lineHeight: "2.3rem", letterSpacing: "-0.02em" }],
        "4xl": ["2.625rem", { lineHeight: "2.8rem", letterSpacing: "-0.025em" }],
        "5xl": ["3.5rem", { lineHeight: "3.6rem", letterSpacing: "-0.03em" }],
      },
      borderRadius: {
        // 6px is the control radius; larger surfaces step up so nested corners stay concentric.
        sm: "calc(var(--radius) - 2px)", // 4px  – chips, kbd, checkboxes
        md: "var(--radius)", //             6px  – buttons, inputs, menu items
        lg: "calc(var(--radius) + 4px)", // 10px – cards, popovers, dialogs
        xl: "calc(var(--radius) + 8px)", // 14px – hero panels, sheets
      },
      boxShadow: {
        subtle: "var(--shadow-subtle)",
        medium: "var(--shadow-medium)",
        float: "var(--shadow-float)",
      },
      transitionTimingFunction: {
        smooth: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "rise-in": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "scale-in": {
          from: { opacity: "0", transform: "scale(0.97)" },
          to: { opacity: "1", transform: "scale(1)" },
        },
        float: {
          "0%, 100%": { transform: "translate3d(0, 0, 0) rotate(var(--r, 0deg))" },
          "50%": { transform: "translate3d(0, -10px, 0) rotate(var(--r, 0deg))" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
        "pulse-dot": {
          "0%": { boxShadow: "0 0 0 0 hsl(var(--success) / 0.5)" },
          "70%": { boxShadow: "0 0 0 6px hsl(var(--success) / 0)" },
          "100%": { boxShadow: "0 0 0 0 hsl(var(--success) / 0)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in": "fade-in 0.3s cubic-bezier(0.2, 0.8, 0.2, 1) both",
        "rise-in": "rise-in 0.4s cubic-bezier(0.2, 0.8, 0.2, 1) both",
        "scale-in": "scale-in 0.25s cubic-bezier(0.2, 0.8, 0.2, 1) both",
        float: "float 7s ease-in-out infinite",
        "pulse-dot": "pulse-dot 2s ease-out infinite",
        shimmer: "shimmer 1.5s infinite",
      },
    },
  },
  plugins: [
    animate,
    require("@tailwindcss/typography"),
    // `pointer-coarse:` — touch screens get 44px targets (Fitts / WCAG 2.5.5).
    plugin(({ addVariant }) => addVariant("pointer-coarse", "@media (pointer: coarse)")),
  ],
} satisfies Config;
