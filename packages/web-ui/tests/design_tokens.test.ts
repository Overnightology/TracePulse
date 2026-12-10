import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FONT_MONO, FONT_SANS, PALETTE, STAGE, STAGE_LIGHT, withAlpha } from "../src/design/palette";

const ROOT = path.resolve(__dirname, "..");
const tokens = readFileSync(path.join(ROOT, "src/design/tokens.css"), "utf-8");
const token = (name: string, css = tokens) => css.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim();
const darkTokens = tokens.slice(tokens.indexOf('\n[data-theme="dark"] {'));

describe("design tokens", () => {
  it("palette.ts mirrors tokens.css", () => {
    expect(PALETTE.paper).toBe(token("surface"));
    expect(PALETTE.ink).toBe(token("text"));
    expect(PALETTE.muted).toBe(token("text-3"));
    expect(PALETTE.rule).toBe(token("border"));
    expect(PALETTE.accent).toBe(token("accent"));
    expect(PALETTE.bad).toBe(token("bad"));
    expect(PALETTE.nt).toEqual({
      A: token("nt-a"), C: token("nt-c"), G: token("nt-g"), T: token("nt-t"), N: token("nt-n"), "-": token("nt-gap"),
    });
  });

  it("gives the masthead stage the same ground in CSS and on the canvas, in each theme", () => {
    expect(STAGE_LIGHT.bg).toBe(token("stage-bg"));
    expect(STAGE_LIGHT.bg).toBe(PALETTE.paper);
    expect(STAGE_LIGHT.readLine).toBe(token("stage-accent"));
    expect(STAGE.bg).toBe(token("stage-bg", darkTokens));
    expect(STAGE.readLine).toBe(token("stage-accent", darkTokens));
  });

  it("keeps the approved accent and G colour", () => {
    expect(token("accent")).toBe("#4f46e5");
    expect(token("nt-g")).toBe("#d97706");
  });

  it("uses Inter and JetBrains Mono everywhere", () => {
    expect(token("font-sans")).toMatch(/^"Inter",/);
    expect(token("font-mono")).toMatch(/^"JetBrains Mono",/);
    expect(FONT_SANS).toMatch(/^Inter,.*sans-serif$/);
    expect(FONT_MONO).toMatch(/^JetBrains Mono,.*monospace$/);
    const html = readFileSync(path.join(ROOT, "index.html"), "utf-8");
    expect(html).toContain("family=Inter:wght@400;500;600");
    expect(html).toContain("family=JetBrains+Mono:wght@400;500");
    expect(html).not.toContain("IBM+Plex");
  });

  it("gives every key in a chart legend its own colour", () => {
    const css = readFileSync(path.join(ROOT, "src/design/components.css"), "utf-8");
    // The colour each legend key resolves to, as a token name
    const colourOf = (cls: string) => {
      const rule = css.match(new RegExp(`[^{}]*\\.tp-key\\.${cls}[^{}]*\\{([^}]*)\\}`));
      return rule?.[1].match(/background:\s*var\(--([a-z0-9-]+)\)/)?.[1] ?? rule?.[1].trim();
    };
    // Keys that appear together in the allele figures and their legends
    const together = ["is-fs", "is-if", "is-edit"].map((c) => [c, colourOf(c)] as const);
    for (const [cls, colour] of together) expect(colour, cls).toBeTruthy();
    const colours = together.map(([, c]) => c);
    expect(new Set(colours).size, `clash among ${JSON.stringify(together)}`).toBe(colours.length);
    // and the resolved values differ too, not just the token names
    const values = colours.map((c) => token(c!));
    expect(new Set(values).size, `clash among ${JSON.stringify(values)}`).toBe(values.length);
  });

  it("paints the intended edit the same colour wherever it is shown", () => {
    const css = readFileSync(path.join(ROOT, "src/design/components.css"), "utf-8");
    const barFill = css.match(/\.tp-hist-bar\.is-edit\s*\{([^}]*)\}/)?.[1];
    const keyRule = css.match(/[^{}]*\.tp-key\.is-edit[^{}]*\{([^}]*)\}/)?.[1];
    expect(barFill).toMatch(/var\(--ok\)/);
    expect(keyRule).toMatch(/var\(--ok\)/);
    // the stacked breakdown in the other card uses it too, so one quantity is one colour
    expect(keyRule).toBeTruthy();
    expect(css).toMatch(/\.tp-stack-seg\.is-hdr[^{}]*\{[^}]*var\(--ok\)/);
  });

  it("converts hex to rgba", () => {
    expect(withAlpha("#4f46e5", 0.07)).toBe("rgba(79, 70, 229, 0.07)");
  });

  it("draws canvas and figures from palette.ts, not literals", () => {
    for (const rel of ["src/features/results/chromatogram/Chromatogram.tsx", "src/lib/figure.ts"]) {
      const src = readFileSync(path.join(ROOT, rel), "utf-8");
      expect(src, rel).not.toMatch(/#[0-9a-fA-F]{6}\b/);
      expect(src, rel).not.toContain("IBM Plex");
    }
  });
});
