import { describe, expect, it } from "vitest";
import {
  describeSubstitutions,
  genomicToCdna,
  hgvsCdnaPosition,
  mapReadToTranscript,
  readCutToGenomic,
  readIndexToGenomic,
  reverseComplement,
} from "../src/genome_map.js";
import { TranscriptStructure } from "../src/types.js";

// Mini gene: exon1 (30 nt) + intron (40 nt) + exon2 (60 nt); CDS = cDNA 4..87 (ATG ... TAA)
const EXON1 = "GGGATGCAGCTGGCCAAGAGCTACGTGCTC";
const INTRON = "GTAAGTCCTTTACGGTCAACTGGATCCATTTGCTCTCCAG";
const EXON2 = "TTCGAGAAGCCTGGACGTCGACCTGCAGTAAGCGGCCGCATTAGGACTTCAACGGCCTTA";
const GENOMIC = EXON1 + INTRON + EXON2;
const CDNA = EXON1 + EXON2;

const tx: TranscriptStructure = {
  transcript_id: "ENSTTEST",
  gene_id: "ENSGTEST",
  gene_symbol: "MINI",
  species: "homo_sapiens",
  chromosome: "1",
  strand: 1,
  cdna_length: CDNA.length,
  cds_start: 4,
  cds_end: 60,
  cds_length: 57,
  protein_length: 18,
  exons: [
    { exon_number: 1, exon_id: "E1", cdna_start: 1, cdna_end: 30, length: 30, genomic_offset_start: 0, genomic_offset_end: 30 },
    { exon_number: 2, exon_id: "E2", cdna_start: 31, cdna_end: 90, length: 60, genomic_offset_start: 70, genomic_offset_end: 130 },
  ],
  exon_junctions_cdna: [30],
  last_exon_junction_cdna: 30,
  cdna_sequence: CDNA,
  genomic_sequence: GENOMIC,
};

const READ = "ACGTACGTACGTACGTACGTAC" + GENOMIC + "TTGACCTAGGTACCAGT";

describe("genome mapping", () => {
  it("maps a read in the same orientation", () => {
    const m = mapReadToTranscript(READ, tx, 20)!;
    expect(m.orientation).toBe("same");
    expect(readIndexToGenomic(m, 22)).toBe(0);
  });

  it("maps a reverse-complement read", () => {
    const rc = reverseComplement(READ);
    const m = mapReadToTranscript(rc, tx, 20)!;
    expect(m.orientation).toBe("reverse");
    // read index of genomic base 0 in the reversed read
    const idx = rc.length - 1 - 22;
    expect(readIndexToGenomic(m, idx)).toBe(0);
  });

  it("converts genomic to cDNA and reports introns as null", () => {
    expect(genomicToCdna(tx, 5)).toBe(6);
    expect(genomicToCdna(tx, 40)).toBeNull();
    expect(genomicToCdna(tx, 75)).toBe(36);
  });

  it("places a cut consistently for both orientations", () => {
    const same = mapReadToTranscript(READ, tx, 20)!;
    const rev = mapReadToTranscript(reverseComplement(READ), tx, 20)!;
    const cutSame = 22 + 80; // first base 3' of the cut at genomic 80 in the forward read
    expect(readCutToGenomic(same, cutSame)).toBe(80);
    // In the reversed read the same cut sits between reversed indices; the first base 3' in transcript orientation is still 80
    const cutRev = READ.length - cutSame;
    expect(readCutToGenomic(rev, cutRev)).toBe(80);
  });

  it("names c. positions in UTRs and CDS", () => {
    expect(hgvsCdnaPosition(tx, 4)).toBe("c.1");
    expect(hgvsCdnaPosition(tx, 2)).toBe("c.-2");
    expect(hgvsCdnaPosition(tx, 62)).toBe("c.*2");
  });

  it("describes a nonsense substitution", () => {
    // Codon 2 is CAG (Gln) at cDNA 7..9; C>T at cDNA 7 makes TAG
    const [eff] = describeSubstitutions(tx, [{ cdnaPos: 7, alt: "T" }]);
    expect(eff.hgvs_c).toBe("c.4C>T");
    expect(eff.hgvs_p).toBe("p.(Gln2Ter)");
    expect(eff.effect).toBe("NONSENSE");
  });

  it("combines two edits in one codon", () => {
    // Codon 3 CTG (Leu) at cDNA 10..12: C>T at 10 and G>A at 12 -> TTA (Leu) synonymous
    const effs = describeSubstitutions(tx, [{ cdnaPos: 10, alt: "T" }, { cdnaPos: 12, alt: "A" }]);
    expect(effs).toHaveLength(1);
    expect(effs[0].hgvs_c).toBe("c.[7C>T;9G>A]");
    expect(effs[0].effect).toBe("SYNONYMOUS");
  });

  it("marks UTR substitutions", () => {
    expect(describeSubstitutions(tx, [{ cdnaPos: 2, alt: "A" }])[0].effect).toBe("UTR");
  });
});
