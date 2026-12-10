/**
 * Colours and fonts for drawing outside CSS (canvas chromatograms, exported SVG figures).
 * Keep in sync with tokens.css — tests/design_tokens.test.ts enforces it.
 * Font stacks are unquoted so they can sit inside an SVG attribute.
 */
export const PALETTE = {
  paper: "#ffffff",
  ink: "#111827",
  muted: "#6b7280",
  rule: "#e5e7eb",
  accent: "#4f46e5",
  bad: "#991b1b",
  nt: { A: "#16a34a", C: "#2563eb", G: "#d97706", T: "#dc2626", N: "#9ca3af", "-": "#374151" },
} as const;

export const FONT_SANS = "Inter, Helvetica, Arial, sans-serif";
export const FONT_MONO = "JetBrains Mono, Menlo, monospace";

export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** The colours the masthead logo draws with: a Sanger trace on an instrument grid, and the glass. */
export type Stage = {
  bg: string;
  shade: string;
  clear: string;
  label: string;
  glass: string;
  glassHi: string;
  grid: string;
  readLine: string;
  glint: string;
  ringFrom: string;
  ringTo: string;
  handleFrom: string;
  handleTo: string;
  nt: Record<"A" | "C" | "G" | "T", string>;
  frameshift: string;
  inFrame: string;
  wt: string;
};

/** The dark theme's stage. The trace keeps the base colours, lifted so they read on the dark ground. */
export const STAGE: Stage = {
  bg: "#0b1020",
  shade: withAlpha("#0b1020", 0.85),
  clear: withAlpha("#0b1020", 0),
  // Position numbers and the N of a mixed base call
  label: withAlpha("#94a3b8", 0.55),
  glass: "#0a0f1e",
  glassHi: "#18213d",
  grid: withAlpha("#94a3b8", 0.08),
  readLine: "#a5b4fc",
  glint: withAlpha("#ffffff", 0.12),
  ringFrom: "#818cf8",
  ringTo: "#4338ca",
  handleFrom: "#4338ca",
  handleTo: "#312e81",
  nt: { A: "#22c55e", C: "#3b82f6", G: "#f59e0b", T: "#ef4444" },
  // The glass's indel chart, in the dark theme's colours for the same marks in the app
  frameshift: "#f87171",
  inFrame: "#8882ed",
  wt: "#94a3b8",
};

/** The light theme's stage: white, like the page, with the app's own base and indel colours. */
export const STAGE_LIGHT: Stage = {
  bg: "#ffffff",
  shade: withAlpha("#ffffff", 0.85),
  clear: withAlpha("#ffffff", 0),
  label: withAlpha("#64748b", 0.6),
  glass: "#eef2ff",
  glassHi: "#ffffff",
  grid: withAlpha("#0f172a", 0.07),
  readLine: "#4f46e5",
  glint: withAlpha("#ffffff", 0.9),
  ringFrom: "#818cf8",
  ringTo: "#4338ca",
  handleFrom: "#4338ca",
  handleTo: "#312e81",
  nt: { A: PALETTE.nt.A, C: PALETTE.nt.C, G: PALETTE.nt.G, T: PALETTE.nt.T },
  frameshift: "#dc2626",
  inFrame: "#4f46e5",
  wt: "#64748b",
};
