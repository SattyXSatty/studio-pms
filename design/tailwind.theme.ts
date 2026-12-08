// Pipeline by Xperienz — Tailwind theme extension (PRD section 14).
// Import tokens.css once in the app root; these names map Tailwind classes to the CSS variables.
// Tailwind v3: spread into `theme.extend` in tailwind.config.ts.
// Tailwind v4: declare the same names in an `@theme` block that points at the CSS variables.

export const pipelineTheme = {
  colors: {
    bg: "var(--bg)",
    surface: {
      1: "var(--surface-1)",
      2: "var(--surface-2)",
      3: "var(--surface-3)",
    },
    border: {
      DEFAULT: "var(--border)",
      strong: "var(--border-strong)",
    },
    text: {
      strong: "var(--text-strong)",
      DEFAULT: "var(--text)",
      2: "var(--text-2)",
      3: "var(--text-3)",
      disabled: "var(--text-disabled)",
    },
    taupe: "var(--taupe)",
    accent: {
      DEFAULT: "var(--accent)",
      hover: "var(--accent-hover)",
      soft: "var(--accent-soft)",
      on: "var(--on-accent)",
    },
    client: { DEFAULT: "var(--client)", soft: "var(--client-soft)" },
    success: { DEFAULT: "var(--success)", soft: "var(--success-soft)" },
    warning: { DEFAULT: "var(--warning)", soft: "var(--warning-soft)" },
    danger: { DEFAULT: "var(--danger)", soft: "var(--danger-soft)" },
  },
  fontFamily: {
    display: ["Outfit", "sans-serif"],
    heading: ["Poppins", "sans-serif"],
    body: ["DM Sans", "sans-serif"],
  },
  borderRadius: {
    pill: "9999px",
    card: "16px",
    input: "12px",
    thumb: "8px",
  },
  boxShadow: {
    popover: "0 12px 32px rgba(0, 0, 0, 0.5)",
  },
} as const;
