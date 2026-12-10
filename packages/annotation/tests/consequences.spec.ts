import { describe, expect, it } from "vitest";
import { baseEditConsequences, findGuideCutInCdna, hdrConsequences } from "../src/consequences.js";
import { mapReadToTranscript, reverseComplement } from "../src/genome_map.js";
import { EnsemblClient } from "../src/ensembl.js";
import { TranscriptStructure } from "../src/types.js";

const EXON1 = "GGGATGCAGCTGGCCAAGAGCTACGTGCTC";
const INTRON = "GTAAGTCCTTTACGGTCAACTGGATCCATTTGCTCTCCAG";
const EXON2 = "TTCGAGAAGCCTGGACGTCGACCTGCAGTAAGCGGCCGCATTAGGACTTCAACGGCCTTA";
const GENOMIC = EXON1 + INTRON + EXON2;
const tx: TranscriptStructure = {
  transcript_id: "ENSTTEST", gene_id: "G", gene_symbol: "MINI", species: "homo_sapiens", chromosome: "1", strand: 1,
  cdna_length: 90, cds_start: 4, cds_end: 60, cds_length: 57, protein_length: 18,
  exons: [
    { exon_number: 1, exon_id: "E1", cdna_start: 1, cdna_end: 30, length: 30, genomic_offset_start: 0, genomic_offset_end: 30 },
    { exon_number: 2, exon_id: "E2", cdna_start: 31, cdna_end: 90, length: 60, genomic_offset_start: 70, genomic_offset_end: 130 },
  ],
  exon_junctions_cdna: [30], last_exon_junction_cdna: 30,
  cdna_sequence: EXON1 + EXON2, genomic_sequence: GENOMIC,
};
const PAD = "ACGTACGTACGTACGTACGTAC";
const READ = PAD + GENOMIC + "TTGACCTAGGTACCAGT";

describe("edit consequences", () => {
  it("names a CBE nonsense edit on a + strand guide", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    // Codon 2 C (cDNA 7 = genomic 6 = read 28) converted C>T at 60%
    const be = {
      editor: "CBE" as const,
      positions: [{ reference_index: PAD.length + 6, converted_fraction: 0.6, is_source_base: true, in_window: true, protospacer_position: 5 }],
    };
    const hit = { strand: "+" as const };
    const [c] = baseEditConsequences(tx, m, hit, be);
    expect(c.kind).toBe("SUBSTITUTION");
    expect(c.hgvs_c).toBe("c.4C>T");
    expect(c.hgvs_p).toBe("p.(Gln2Ter)");
    expect(c.fraction).toBe(0.6);
  });

  it("handles a reverse-read and minus-strand guide", () => {
    const rcRead = reverseComplement(READ);
    const m = mapReadToTranscript(rcRead, tx, 20)!;
    // Same genomic base (6), now at read index L-1-(PAD+6); read base is G, protospacer strand (-) base is C -> T
    const readIndex = rcRead.length - 1 - (PAD.length + 6);
    const be = { editor: "CBE" as const, positions: [{ reference_index: readIndex, converted_fraction: 0.5, is_source_base: true, in_window: true, protospacer_position: 5 }] };
    const [c] = baseEditConsequences(tx, m, { strand: "-" as const }, be);
    expect(c.hgvs_c).toBe("c.4C>T");
  });

  it("reports intronic edits without protein change", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    const be = { editor: "CBE" as const, positions: [{ reference_index: PAD.length + 45, converted_fraction: 0.4, is_source_base: true, in_window: true, protospacer_position: 5 }] };
    const [c] = baseEditConsequences(tx, m, { strand: "+" as const }, be);
    expect(c.location).toBe("INTRONIC");
    expect(c.hgvs_p).toBeNull();
  });

  const abeAt = (reference_index: number) => ({
    editor: "ABE" as const,
    positions: [{ reference_index, converted_fraction: 0.4, is_source_base: true, in_window: true, protospacer_position: 6 }],
  });

  it("numbers intronic edits from the nearer exon boundary", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    expect(baseEditConsequences(tx, m, { strand: "+" as const }, abeAt(PAD.length + 45))[0].hgvs_c).toBe("c.27+16A>G");
    expect(baseEditConsequences(tx, m, { strand: "+" as const }, abeAt(PAD.length + 60))[0].hgvs_c).toBe("c.28-10A>G");
  });

  it("names a promoter edit as promoter and numbers it upstream of the ATG", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    // 10 bp before the start site, with three 5' UTR bases before the ATG
    const [plus] = baseEditConsequences(tx, m, { strand: "+" as const }, abeAt(PAD.length - 10));
    expect(plus).toMatchObject({ location: "PROMOTER", hgvs_c: "c.-13A>G", hgvs_p: null, cdna_pos: null });
    // A minus-strand guide converts the T opposite its A
    expect(baseEditConsequences(tx, m, { strand: "-" as const }, abeAt(PAD.length - 10))[0].hgvs_c).toBe("c.-13T>C");
  });

  it("numbers an edit past the transcript's end from the stop codon", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    const [c] = hdrConsequences(tx, m, { intended_edits: [{ reference_index: PAD.length + 132, ref: "G", alt: "A" }] }, 0.3);
    expect(c).toMatchObject({ location: "DOWNSTREAM", hgvs_c: "c.*33G>A" });
  });

  it("describes HDR substitutions and insertions", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    const subs = hdrConsequences(tx, m, { intended_edits: [{ reference_index: PAD.length + 6, ref: "C", alt: "T" }] }, 0.4);
    expect(subs[0].hgvs_p).toBe("p.(Gln2Ter)");
    const ins = hdrConsequences(tx, m, { intended_edits: [{ reference_index: PAD.length + 10, ref: "", alt: "GAATTC" }] }, 0.4);
    expect(ins[0].kind).toBe("INSERTION");
    expect(ins[0].hgvs_p).toBe("p.(in-frame)");
  });

  it("finds the real ELANE guide in the cDNA", async () => {
    const t = await new EnsemblClient({ forceOffline: true }).getTranscriptStructure("ENST00000263621");
    expect(findGuideCutInCdna(t, "CTGCGCGGAGGCCACTTCTG")).toBe(188);
  });
});
