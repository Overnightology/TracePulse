import { describe, expect, it } from "vitest";
import { ampliconTrack, proteinTrack, transcriptTrack } from "../src/features.js";
import type { AnalysisRecord } from "../src/contract.js";

const record = {
  mode: "HDR",
  core: {
    guide_hit: { strand: "-", protospacer_start: 30, protospacer_end: 50, pam_start: 27, cut_index: 33, guide: "X", pam_stripped: false },
    hdr_design: { intended_edits: [{ reference_index: 36, ref: "A", alt: "G" }] },
    reference: { base_calls: "A".repeat(100) },
  },
  settings: { base_editor: null },
} as unknown as AnalysisRecord;

describe("sequence features", () => {
  it("builds amplicon features for guide, PAM, cut and edits", () => {
    const t = ampliconTrack(record, null, null);
    const byKind = Object.fromEntries(t.features.map((f) => [f.kind, f]));
    expect(byKind.guide).toMatchObject({ start: 30, end: 50, strand: -1 });
    expect(byKind.pam).toMatchObject({ start: 27, end: 30 });
    expect(byKind.cut).toMatchObject({ start: 33, end: 33 });
    expect(byKind.edit).toMatchObject({ start: 36, end: 37, label: "A>G" });
    expect(t.sequence).toHaveLength(100);
  });

  it("marks the base-editing window on the protospacer strand", () => {
    const be = { ...record, mode: "BASE_EDITING", settings: { base_editor: { type: "CBE", window_start: 4, window_end: 8 } } } as unknown as AnalysisRecord;
    const win = ampliconTrack(be, null, null).features.find((f) => f.kind === "window")!;
    // minus strand: position p sits at protospacer_end - p -> positions 4..8 = indices 42..46
    expect([win.start, win.end]).toEqual([42, 47]);
  });

  it("builds transcript exon/CDS/cut features", () => {
    const tx: any = {
      transcript_id: "T", gene_symbol: "G", cds_start: 4, cds_end: 60, cdna_sequence: "A".repeat(90),
      exons: [{ exon_number: 1, cdna_start: 1, cdna_end: 30 }, { exon_number: 2, cdna_start: 31, cdna_end: 90 }],
    };
    const t = transcriptTrack(tx, 40, "ZZZZZZZZZZZZZZZZZZZZ");
    expect(t.features.filter((f) => f.kind === "exon").map((f) => [f.start, f.end])).toEqual([[0, 30], [30, 90]]);
    expect(t.features.find((f) => f.kind === "cds")).toMatchObject({ start: 3, end: 60 });
    expect(t.features.find((f) => f.kind === "cut")).toMatchObject({ start: 39, end: 39 });
    expect(t.translation).toEqual({ start: 3, end: 60 });
  });

  it("builds protein features", () => {
    const t = proteinTrack("P", "M".repeat(50), [{ type: "Domain", description: "Ig-like", start: 5, end: 20 }], 12, 30);
    expect(t.features.find((f) => f.kind === "domain")).toMatchObject({ start: 4, end: 20, label: "Ig-like" });
    expect(t.features.filter((f) => f.kind === "residue").map((f) => f.label)).toEqual(["Cut 12", "Stop 30"]);
  });
});
