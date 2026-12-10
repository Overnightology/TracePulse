import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const EXAMPLES = at("../public/examples/");
const index = JSON.parse(readFileSync(at("../public/examples/examples.json"), "utf8"));
const manifest = JSON.parse(readFileSync(at("../../../tests/fixtures/elane/manifest.json"), "utf8"));

/** Same rule as pair_key in engine-dsp/tracepulse_dsp/analysis.py. */
const pairKey = (name: string) => {
  const stem = name.replace(/\.ab1$/i, "");
  return stem.replace(/[\s_.-]*(f|r|fw|fwd|rv|rev|forward|reverse)$/i, "").toLowerCase() || stem.toLowerCase();
};

describe("example bundle", () => {
  it("has one entry per panel module, in panel order", () => {
    expect(index.map((e: { key: string }) => e.key)).toEqual(manifest.modules.map((m: { key: string }) => m.key));
  });

  it("lists only files that exist, and a zip per module", () => {
    for (const e of index) {
      for (const f of [e.reference, ...(e.reference_reverse ? [e.reference_reverse] : []), ...e.samples, e.zip]) {
        expect(existsSync(EXAMPLES + f), f).toBe(true);
      }
    }
  });

  it("uses the panel's guides, donor and pegRNA extension", () => {
    for (const e of index) {
      const m = manifest.modules.find((x: { key: string }) => x.key === e.key);
      expect(e.guide).toBe(m.guides[0].protospacer_5_to_3);
      if (e.guide2) expect(e.guide2).toBe(m.guides[1].protospacer_5_to_3);
      if (e.donor) expect(e.donor).toBe(m.reagents["ssODN sense 5'-3'"]);
      if (e.pegrna_extension) expect(e.pegrna_extension).toBe(m.reagents["pegRNA 3' extension 5'-3'"]);
    }
  });

  it("names the knockout example's reverse reads so they pair with their forward reads", () => {
    const m1 = index.find((e: { key: string }) => e.key === "M1_knockout_exon2");
    const base = (p: string) => p.split("/").pop()!;
    expect(pairKey(base(m1.reference_reverse))).toBe(pairKey(base(m1.reference)));
    const names = m1.samples.map(base);
    expect(names).toContain("M1_02_homozygous_del1_R.ab1");
    expect(names.filter((n: string) => pairKey(n) === "m1_02_homozygous_del1")).toHaveLength(2);
  });

  it("marks every example as simulated", () => {
    for (const e of index) expect(e.summary + e.name).toMatch(/simulated|Example/i);
    expect(readFileSync(EXAMPLES + "M5_hdr_G214R/README.txt", "utf8")).toMatch(/simulated reads/i);
  });
});
