import { describe, expect, it } from "vitest";
import type { GeneTranscripts } from "@tracepulse/annotation";
import { transcriptCoverage } from "../src/biology.js";

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
const rc = (s: string) => s.split("").reverse().map((c) => COMPLEMENT[c]).join("");
const filler = (n: number, seed: number) => {
  let s = seed;
  return Array.from({ length: n }, () => "ACGT"[(s = (s * 48271 + 11) % 2147483647) % 4]).join("");
};

describe("transcript coverage on a minus-strand gene", () => {
  it("places the cut on the chromosome, not on the reverse-complemented span", async () => {
    const GUIDE = "CTGCGCGGAGGCCACTTCTG";
    // Plus-strand chromosome from 1,000,000; the guide's cut falls after 1,000,000 + 136
    const chromosome = filler(120, 3) + GUIDE + "CGG" + filler(857, 9);
    const cut = 1_000_000 + 136;
    const exon = (start: number, end: number) => ({ start, end });
    const transcript = (id: string, exons: { start: number; end: number }[]) => ({
      transcript_id: id, name: id, biotype: "protein_coding", is_canonical: id === "hit",
      start: exons[0].start, end: exons[exons.length - 1].end, cds_start: exons[0].start, cds_end: exons[exons.length - 1].end, exons,
    });
    const gene: GeneTranscripts = {
      gene_id: "ENSG1", gene_symbol: "GENE1", chromosome: "1", strand: -1, start: 1_000_000, end: 1_000_999,
      transcripts: [transcript("hit", [exon(cut - 50, cut + 50)]), transcript("miss", [exon(1_000_600, 1_000_700)])],
    };
    const deps = { ensembl: { getGeneTranscripts: async () => ({ gene, span: rc(chromosome), span_start: 1_000_000 }) } } as never;
    const result = await transcriptCoverage("GENE1", GUIDE, deps);
    expect(result?.coverage.cut_position).toBe(cut);
    expect(result?.coverage.coding_hit).toBe(1);
    expect(result?.coverage.coding_transcripts.find((t) => t.transcript_id === "hit")?.placement).toBe("coding");
  });
});
