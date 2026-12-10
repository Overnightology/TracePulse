/**
 * A prime edit or a donor knock-in changes bases without changing length, so it has no
 * indel shift to be found under. Translating it is what puts the edited protein in front
 * of the consequence table, the assessment and the structure prediction, instead of an
 * indel byproduct that may be a fraction of a percent of the well.
 */

import { describe, expect, it } from "vitest";
import { OrfTracker } from "../src/orf.js";
import type { TranscriptStructure } from "../src/types.js";

// A small transcript: 5' UTR (3 nt) then a 60 nt CDS ending in TAA, in one exon
const CDS = "ATGACCCTCGGCCGCCGACTCGCGTGTCTTTTCCTCGCCTGTGTCCTGCCGGCCTTGTAA";
const CDNA = "GGG" + CDS + "TTTTT";
const tx: TranscriptStructure = {
  transcript_id: "ENSTTEST",
  gene_id: "ENSGTEST",
  gene_symbol: "MINI",
  species: "homo_sapiens",
  chromosome: "19",
  strand: 1,
  cdna_length: CDNA.length,
  cds_start: 4,
  cds_end: 3 + CDS.length,
  cds_length: CDS.length,
  protein_length: CDS.length / 3 - 1,
  exons: [],
  exon_junctions_cdna: [],
  last_exon_junction_cdna: null,
  cdna_sequence: CDNA,
} as unknown as TranscriptStructure;

const tracker = new OrfTracker();

describe("translating a templated allele", () => {
  it("reports the missense change and keeps the protein full length", () => {
    // cDNA 7 is the first base of codon 2 (ACC, Thr); G there makes GCC, Ala
    const outcome = tracker.trackTemplatedAllele(tx, 10, [{ cdna_pos: 7, ref: "A", alt: "G" }], 0.46, "PE");

    expect(outcome.kind).toBe("templated");
    expect(outcome.shift_str).toBe("PE");
    expect(outcome.shift).toBe(0);
    expect(outcome.is_frameshift).toBe(false);
    expect(outcome.efficiency).toBe(0.46);
    expect(outcome.ptc_detected).toBe(false);
    expect(outcome.mutant_protein_sequence.startsWith("MA")).toBe(true);
    expect(outcome.mutant_protein_sequence).toHaveLength(tx.protein_length! + 1); // includes the stop
  });

  it("finds a premature stop when the edit makes one", () => {
    // Codon 2 ACC -> TAA
    const outcome = tracker.trackTemplatedAllele(
      tx,
      10,
      [
        { cdna_pos: 7, ref: "A", alt: "T" },
        { cdna_pos: 8, ref: "C", alt: "A" },
        { cdna_pos: 9, ref: "C", alt: "A" },
      ],
      0.9,
      "HDR"
    );
    expect(outcome.ptc_detected).toBe(true);
    expect(outcome.ptc_residue_index).toBe(2);
    expect(outcome.mutant_protein_sequence).toBe("M*");
  });

  it("treats a donor that changes length as the frameshift it is", () => {
    const outcome = tracker.trackTemplatedAllele(tx, 10, [{ cdna_pos: 7, ref: "A", alt: "" }], 0.5, "HDR");
    expect(outcome.shift).toBe(-1);
    expect(outcome.is_frameshift).toBe(true);
  });

  it("leaves an in-frame insertion in frame", () => {
    const outcome = tracker.trackTemplatedAllele(tx, 10, [{ cdna_pos: 7, ref: "", alt: "GGG" }], 0.5, "HDR");
    expect(outcome.shift).toBe(3);
    expect(outcome.is_frameshift).toBe(false);
  });

  it("marks an indel allele and the unedited allele for what they are", () => {
    expect(tracker.trackIndelAllele(tx, 10, 0, 0.5).kind).toBe("wild_type");
    expect(tracker.trackIndelAllele(tx, 10, 1, 0.5).kind).toBe("indel");
  });

  it("refuses an edit whose reference base is not the one in the transcript", () => {
    expect(() => tracker.trackTemplatedAllele(tx, 10, [{ cdna_pos: 7, ref: "T", alt: "G" }], 0.5, "PE")).toThrow(
      /does not match/i
    );
  });
});
