import { describe, expect, it } from "vitest";
import { allelesToCsv, buildMarkdown } from "../src/lib/export";
import { koRecord, koSample } from "./fixtures";

describe("export", () => {
  it("writes an allele CSV", () => {
    const lines = allelesToCsv(koSample).trim().split("\n");
    expect(lines[0]).toBe("label,category,frequency,n_deleted,n_inserted,n_mutated,aligned_sequence,reference_sequence");
    expect(lines[1].startsWith("-1,INDEL,0.2059,1,0,0,")).toBe(true);
    expect(lines).toHaveLength(5);
  });
  it("builds a markdown report without a knockout report", () => {
    const md = buildMarkdown(koRecord, koSample);
    expect(md).toContain("# ELANE knockout example · elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1");
    expect(md).toContain("Knockout score: 80.1%");
    expect(md).toContain("| −1 del | 20.6% |");
  });
});
