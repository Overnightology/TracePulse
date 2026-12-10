/**
 * Placing a guide's cut in a gene span, and reading off which transcripts it reaches.
 *
 * The cut coordinate is the base 5' of the blunt cut on the plus strand, the same
 * convention the engine and the ELANE panel use, so the two can be compared directly.
 */

import { describe, expect, it } from "vitest";
import {
  coverageAtCut,
  findCutInSpan,
  parseGeneTranscripts,
  placeInTranscript,
  type GeneTranscript,
} from "../src/gene_transcripts.js";

// A 300 base span starting at chr19:852,100, with the two ELANE guides placed in it
const SPAN_START = 852_100;
const filler = (n: number, seed: number) => {
  let s = seed;
  return Array.from({ length: n }, () => "ACGT"[(s = (s * 48271 + 11) % 2147483647) % 4]).join("");
};
// The published knockout guide, on the plus strand with its CGG PAM
const KO_GUIDE = "CTGCGCGGAGGCCACTTCTG";
const spanPlus = filler(120, 3) + KO_GUIDE + "CGG" + filler(157, 9);
// The published 5' promoter guide, whose protospacer is on the minus strand
const PROM_GUIDE = "GAGGCCGTTGCATTGCCCCA";
const rc = (s: string) => s.split("").reverse().map((b) => ({ A: "T", C: "G", G: "C", T: "A" })[b]!).join("");
const spanMinus = filler(60, 5) + "CCG" + rc(PROM_GUIDE) + filler(157, 11);

describe("finding a cut in a gene span", () => {
  it("places a plus-strand cut three bases from the PAM", () => {
    const hit = findCutInSpan(spanPlus, SPAN_START, KO_GUIDE)!;
    expect(hit.strand).toBe("+");
    // protospacer starts at index 120, so the cut sits between index 136 and 137
    expect(hit.cut_position).toBe(SPAN_START + 136);
  });

  it("places a minus-strand cut three bases from its PAM", () => {
    const hit = findCutInSpan(spanMinus, SPAN_START, PROM_GUIDE)!;
    expect(hit.strand).toBe("-");
    // The PAM occupies indices 60-62 and the protospacer 63-82. Counting three bases from
    // the PAM along the protospacer strand puts the cut between indices 65 and 66, and the
    // lower of those is the coordinate reported, as the panel and the engine both do.
    expect(hit.cut_position).toBe(SPAN_START + 65);
  });

  it("counts down the chromosome on a minus-strand gene, whose span Ensembl serves reverse-complemented", () => {
    // The same plus-strand chromosome as the first test, served as a minus-strand gene's span
    const hit = findCutInSpan(rc(spanPlus), SPAN_START, KO_GUIDE, -1)!;
    expect(hit.strand).toBe("+");
    expect(hit.cut_position).toBe(SPAN_START + 136);
    const minus = findCutInSpan(rc(spanMinus), SPAN_START, PROM_GUIDE, -1)!;
    expect(minus.strand).toBe("-");
    expect(minus.cut_position).toBe(SPAN_START + 65);
  });

  it("refuses to guess when the guide appears twice", () => {
    expect(findCutInSpan(spanPlus + spanPlus, SPAN_START, KO_GUIDE)).toBeNull();
  });

  it("returns null when the guide is absent", () => {
    expect(findCutInSpan(spanPlus, SPAN_START, "TTTTTTTTTTTTTTTTTTTT")).toBeNull();
  });

  it("returns null for something that is not a protospacer", () => {
    expect(findCutInSpan(spanPlus, SPAN_START, "not a sequence")).toBeNull();
  });
});

const transcript = (over: Partial<GeneTranscript>): GeneTranscript => ({
  transcript_id: "ENST1",
  name: "T-1",
  biotype: "protein_coding",
  is_canonical: false,
  start: 1000,
  end: 2000,
  cds_start: 1200,
  cds_end: 1800,
  exons: [
    { start: 1000, end: 1300 },
    { start: 1600, end: 2000 },
  ],
  ...over,
});

describe("placing a position in a transcript", () => {
  it("calls a coding exon base coding", () => {
    expect(placeInTranscript(transcript({}), 1250)).toBe("coding");
  });

  it("calls an exon base outside the translated region untranslated", () => {
    expect(placeInTranscript(transcript({}), 1100)).toBe("untranslated_exon");
  });

  it("calls a base between exons intronic", () => {
    expect(placeInTranscript(transcript({}), 1400)).toBe("intronic");
  });

  it("calls a base beyond the transcript outside", () => {
    expect(placeInTranscript(transcript({}), 2500)).toBe("outside");
  });

  it("treats a transcript with no translation as untranslated throughout", () => {
    expect(placeInTranscript(transcript({ cds_start: null, cds_end: null }), 1250)).toBe("untranslated_exon");
  });
});

describe("coverage across a gene", () => {
  it("counts only protein-coding transcripts in the verdict", () => {
    const coverage = coverageAtCut(
      {
        gene_id: "ENSG1",
        gene_symbol: "GENE",
        chromosome: "19",
        strand: 1,
        start: 1000,
        end: 2000,
        transcripts: [
          transcript({ transcript_id: "ENST1", is_canonical: true }),
          transcript({ transcript_id: "ENST2", exons: [{ start: 1600, end: 2000 }], start: 1600 }),
          transcript({ transcript_id: "ENST3", biotype: "retained_intron", cds_start: null, cds_end: null }),
        ],
      },
      1250
    );
    expect(coverage.coding_total).toBe(2);
    expect(coverage.coding_hit).toBe(1);
    expect(coverage.other_transcripts).toHaveLength(1);
    expect(coverage.coding_transcripts.map((t) => t.placement)).toEqual(["coding", "outside"]);
  });
});

describe("parsing an Ensembl gene lookup", () => {
  it("reads transcripts, their exons and the translated region", () => {
    const gene = parseGeneTranscripts({
      id: "ENSG00000197561",
      display_name: "ELANE",
      seq_region_name: "19",
      strand: 1,
      start: 850951,
      end: 856247,
      Transcript: [
        {
          id: "ENST00000263621",
          display_name: "ELANE-201",
          biotype: "protein_coding",
          is_canonical: 1,
          start: 852303,
          end: 856243,
          Translation: { start: 852329, end: 856164 },
          Exon: [
            { start: 855958, end: 856243 },
            { start: 852303, end: 852395 },
          ],
        },
      ],
    });
    expect(gene.gene_symbol).toBe("ELANE");
    expect(gene.transcripts[0].is_canonical).toBe(true);
    expect(gene.transcripts[0].cds_start).toBe(852329);
    // exons come back sorted by position, whatever order Ensembl listed them in
    expect(gene.transcripts[0].exons[0].start).toBe(852303);
  });
});
