/**
 * Turning a base-editing result into edits on the transcript, so the edited protein can be
 * translated. The strand reasoning is the part worth pinning: the editor acts on the
 * protospacer strand, which is not always the transcript's.
 */

import { describe, expect, it } from "vitest";
import { baseEditCdnaEdits } from "../src/consequences.js";
import { mapReadToTranscript, reverseComplement } from "../src/genome_map.js";
import type { TranscriptStructure } from "../src/types.js";

// One exon, so cDNA and genomic coordinates run together; CDS starts at cDNA 4
const CDS = "ATGACCCTCGGCCGCCGACTCGCGTGTCTTTTCCTCGCCTGTGTCCTGCCGGCCTTGTAA";
const CDNA = "GGG" + CDS + "TTTTT";
const tx = {
  transcript_id: "ENSTTEST",
  gene_symbol: "MINI",
  chromosome: "19",
  strand: 1,
  cdna_length: CDNA.length,
  cds_start: 4,
  cds_end: 3 + CDS.length,
  exons: [{ exon_number: 1, exon_id: "E1", cdna_start: 1, cdna_end: CDNA.length, length: CDNA.length, genomic_offset_start: 0, genomic_offset_end: CDNA.length }],
  exon_junctions_cdna: [],
  last_exon_junction_cdna: null,
  cdna_sequence: CDNA,
  genomic_sequence: CDNA,
  genomic_start: 1,
  genomic_end: CDNA.length,
} as unknown as TranscriptStructure;

const position = (over: Partial<{ reference_index: number; converted_fraction: number; is_source_base: boolean; in_window: boolean; protospacer_position: number }> = {}) => ({
  reference_index: 6,
  converted_fraction: 0.8,
  is_source_base: true,
  in_window: true,
  protospacer_position: 5,
  ...over,
});

describe("base edits as transcript edits", () => {
  const forwardRead = CDNA;
  const forwardMap = mapReadToTranscript(forwardRead, tx)!;

  it("reads a CBE edit on a plus-strand guide straight off the read", () => {
    // read index 7 is cDNA 8, the C of codon 2 (ACC)
    const edits = baseEditCdnaEdits(tx, forwardMap, { strand: "+" }, { editor: "CBE", positions: [position({ reference_index: 7 })] });
    expect(edits).toEqual([{ cdna_pos: 8, ref: "C", alt: "T" }]);
  });

  it("complements the product for a minus-strand guide", () => {
    // read index 4 is cDNA 5, a T; a CBE on the minus strand turns the C beneath it into T,
    // which reads as A here
    const edits = baseEditCdnaEdits(tx, forwardMap, { strand: "-" }, { editor: "CBE", positions: [position({ reference_index: 4 })] });
    expect(edits).toEqual([{ cdna_pos: 5, ref: "T", alt: "A" }]);
  });

  it("uses G for an ABE on a plus-strand guide", () => {
    const edits = baseEditCdnaEdits(tx, forwardMap, { strand: "+" }, { editor: "ABE", positions: [position({ reference_index: 3 })] });
    expect(edits).toEqual([{ cdna_pos: 4, ref: "A", alt: "G" }]);
  });

  it("complements again when the read itself maps in reverse", () => {
    const reverseRead = reverseComplement(CDNA);
    const reverseMap = mapReadToTranscript(reverseRead, tx)!;
    expect(reverseMap.orientation).toBe("reverse");
    // The same cDNA position, reached from the other end of the read
    const readIndex = reverseRead.length - 1 - 7;
    const edits = baseEditCdnaEdits(tx, reverseMap, { strand: "+" }, { editor: "CBE", positions: [position({ reference_index: readIndex })] });
    expect(edits).toEqual([{ cdna_pos: 8, ref: "C", alt: "A" }]);
  });

  it("leaves out positions that did not convert, and those below the threshold", () => {
    const edits = baseEditCdnaEdits(tx, forwardMap, { strand: "+" }, {
      editor: "CBE",
      positions: [
        position({ converted_fraction: 0.02 }),
        position({ reference_index: 10, is_source_base: false }),
        position({ reference_index: 11, converted_fraction: 0.5 }),
      ],
    });
    expect(edits).toHaveLength(1);
    expect(edits[0].cdna_pos).toBe(12);
  });

  it("keeps a bystander, which changes the protein as much as a target does", () => {
    const edits = baseEditCdnaEdits(tx, forwardMap, { strand: "+" }, {
      editor: "CBE",
      positions: [position(), position({ reference_index: 11, in_window: false, converted_fraction: 0.3 })],
    });
    expect(edits.map((e) => e.cdna_pos)).toEqual([7, 12]);
  });

  it("returns nothing without a cDNA sequence to read the reference from", () => {
    expect(baseEditCdnaEdits({ ...tx, cdna_sequence: undefined } as TranscriptStructure, forwardMap, { strand: "+" }, { editor: "CBE", positions: [position()] })).toEqual([]);
  });
});
