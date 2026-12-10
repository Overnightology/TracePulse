/**
 * The rule engine's note on how many transcripts a cut actually reaches. For a knockout this is the
 * difference between losing the protein and losing one isoform of it.
 */

import { describe, expect, it } from "vitest";
import { transcriptCoverageNote, type CutCoverageInput } from "./index.js";

const hit = (id: string, placement: CutCoverageInput["coding_transcripts"][number]["placement"], canonical = false) => ({
  transcript_id: id,
  name: id.replace("ENST0000", "T-"),
  biotype: "protein_coding",
  is_canonical: canonical,
  placement,
});

const coverage = (
  coding: CutCoverageInput["coding_transcripts"],
  other: CutCoverageInput["other_transcripts"] = []
): CutCoverageInput => ({
  gene_symbol: "ELANE",
  chromosome: "19",
  cut_position: 852969,
  coding_transcripts: coding,
  other_transcripts: other,
  coding_total: coding.length,
  coding_hit: coding.filter((t) => t.placement === "coding").length,
});

describe("the transcript coverage note", () => {
  it("says so plainly when every transcript is hit", () => {
    const note = transcriptCoverageNote(
      coverage([hit("ENST00000263621", "coding", true), hit("ENST00000590230", "coding")])
    );
    expect(note.level).toBe("info");
    expect(note.code).toBe("TRANSCRIPTS_ALL");
    expect(note.message).toMatch(/all 2/i);
  });

  it("warns and names the transcripts left alone when only some are hit", () => {
    const note = transcriptCoverageNote(
      coverage([
        hit("ENST00000263621", "coding", true),
        hit("ENST00000590230", "intronic"),
        hit("ENST00000958526", "outside"),
      ])
    );
    expect(note.level).toBe("warning");
    expect(note.code).toBe("TRANSCRIPTS_PARTIAL");
    expect(note.message).toMatch(/1 of 3/);
    expect(note.message).toContain("ENST00000590230");
    expect(note.message).toContain("ENST00000958526");
  });

  it("says the cut misses the coding sequence entirely", () => {
    const note = transcriptCoverageNote(
      coverage([hit("ENST00000263621", "untranslated_exon", true), hit("ENST00000590230", "outside")])
    );
    expect(note.level).toBe("info");
    expect(note.code).toBe("TRANSCRIPTS_NONE_CODING");
    expect(note.message).toMatch(/no transcript|outside the coding sequence/i);
  });

  it("names the single transcript case without counting", () => {
    const note = transcriptCoverageNote(coverage([hit("ENST00000263621", "coding", true)]));
    expect(note.code).toBe("TRANSCRIPTS_ALL");
    expect(note.message).toMatch(/only transcript|its single/i);
  });

  it("returns nothing to say when the gene has no coding transcript", () => {
    expect(transcriptCoverageNote(coverage([]))).toBeNull();
  });

  it("mentions non-coding transcripts only when the cut lands in one", () => {
    const withHit = transcriptCoverageNote(
      coverage([hit("ENST00000263621", "coding", true)], [
        { transcript_id: "ENST00000600000", name: "ELANE-210", biotype: "retained_intron", is_canonical: false, placement: "untranslated_exon" },
      ])
    );
    expect(withHit.message).toMatch(/retained_intron|1 other transcript/);
    const withoutHit = transcriptCoverageNote(
      coverage([hit("ENST00000263621", "coding", true)], [
        { transcript_id: "ENST00000600000", name: "ELANE-210", biotype: "retained_intron", is_canonical: false, placement: "outside" },
      ])
    );
    expect(withoutHit.message).not.toMatch(/retained_intron/);
  });
});
