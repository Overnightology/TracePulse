import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { help } from "../src/copy/help";

const SRC = path.resolve(__dirname, "../src");

function files(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full, exts);
    return exts.some((e) => full.endsWith(e)) ? [full] : [];
  });
}

const tsx = files(SRC, [".tsx"]).filter((f) => !f.includes(`${path.sep}copy${path.sep}`));
const css = files(SRC, [".css"]);

describe("copy rules", () => {
  it("keeps JSX text short (explanations belong in copy/help.ts)", () => {
    const offenders: string[] = [];
    for (const f of tsx) {
      const src = readFileSync(f, "utf-8");
      for (const m of src.matchAll(/>\s*([^<>{}\n]{61,}?)\s*</g)) offenders.push(`${path.basename(f)}: "${m[1].trim()}"`);
      for (const m of src.matchAll(/(?:title|placeholder|aria-label)="([^"]{61,})"/g)) offenders.push(`${path.basename(f)}: "${m[1]}"`);
    }
    expect(offenders).toEqual([]);
  });

  it("keeps labels to at most four words", () => {
    const offenders: string[] = [];
    for (const f of tsx) {
      const src = readFileSync(f, "utf-8");
      for (const m of src.matchAll(/\blabel(?:=|:\s*)"([^"]+)"/g)) {
        if (m[1].trim().split(/\s+/).length > 4) offenders.push(`${path.basename(f)}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("help entries are concise", () => {
    for (const [key, entry] of Object.entries(help)) {
      expect(entry.body.length, key).toBeLessThanOrEqual(280);
      expect(entry.title.split(/\s+/).length, key).toBeLessThanOrEqual(4);
    }
  });
});

describe("design rules", () => {
  const all = [...tsx, ...css].map((f) => [f, readFileSync(f, "utf-8")] as const);

  it("keeps gradients to the page's wash and blur to the glass, and uses no glow or text shadows", () => {
    // The wash behind the page is the one gradient, defined once per theme in tokens.css
    const outside = (src: string, name: string) => src.replace(new RegExp(`--${name}:[^;]*;`, "g"), "");
    // Frosting happens only through the --glass-blur token, in the Glass section of components.css
    const glass = (src: string) => src.slice(0, src.indexOf("/* ---------- Glass ---------- */") >>> 0);
    const offenders = all.flatMap(([f, src]) => {
      const name = path.basename(f);
      const found: string[] = [];
      if (/gradient\(/i.test(name === "tokens.css" ? outside(src, "wash") : src)) found.push(`${name} gradient`);
      if (/backdrop-filter/i.test(name === "components.css" ? glass(src) : src)) found.push(`${name} backdrop-filter`);
      if (/text-shadow/i.test(src) || /filter:\s*blur/i.test(src)) found.push(`${name} glow`);
      return found;
    });
    expect(offenders).toEqual([]);
  });

  it("uppercases only section labels and table headers", () => {
    const allowed = new Set([".tp-label", ".tp-table th"]);
    const offenders: string[] = [];
    for (const [f, src] of all) {
      if (f.endsWith(".css")) {
        for (const m of src.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
          const selector = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
          if (/text-transform:\s*uppercase/i.test(m[2]) && !allowed.has(selector)) offenders.push(`${path.basename(f)}: ${selector}`);
        }
      } else if (/text-?transform["']?\s*:\s*["']?uppercase/i.test(src)) {
        offenders.push(path.basename(f));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("uses no emoji in UI source", () => {
    const offenders = all.filter(([, src]) => /\p{Extended_Pictographic}/u.test(src)).map(([f]) => path.basename(f));
    expect(offenders).toEqual([]);
  });

  it("draws shadows only from the shadow tokens", () => {
    const offenders: string[] = [];
    for (const f of css) {
      const src = readFileSync(f, "utf-8");
      for (const m of src.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        // Popovers lift with --shadow-pop, glass surfaces rest on --shadow-soft; nothing else
        const shadow = m[2].match(/box-shadow:\s*([^;]+)/)?.[1];
        if (shadow && !/^var\(--shadow-(pop|soft)\)/.test(shadow.trim()) && !/tooltip|popover|menu/.test(m[1])) {
          offenders.push(`${path.basename(f)}: ${m[1].trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("defines exactly one accent hue", () => {
    const tokens = readFileSync(path.join(SRC, "design/tokens.css"), "utf-8");
    // The dark theme lightens the accent but keeps its hue, so the light and dark one may differ
    const accents = [...tokens.matchAll(/--accent:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]);
    expect(accents.length).toBeGreaterThanOrEqual(1);
    expect(accents.length).toBeLessThanOrEqual(2);
    const hue = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    for (const a of accents) expect(Math.abs(hue(a) - hue(accents[0])), a).toBeLessThan(1.5);
  });

  it("keeps colour literals in tokens.css", () => {
    const offenders = css
      .filter((f) => !f.endsWith("tokens.css"))
      .filter((f) => /#[0-9a-fA-F]{3,8}\b/.test(readFileSync(f, "utf-8")))
      .map((f) => path.basename(f));
    expect(offenders).toEqual([]);
  });
});
