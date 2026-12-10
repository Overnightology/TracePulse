/**
 * Every annotated transcript of a gene, and where a cut falls in each of them.
 *
 * A gene usually has more than one transcript, and a cut that disrupts the coding
 * sequence of one does not necessarily touch another: first exons start at different
 * places, and an isoform can skip the exon that was cut. For a knockout that is the
 * difference between losing the protein and losing one isoform of it, so it is worth
 * knowing before the clones are screened rather than after.
 */

import { TranscriptStructure } from "./types.js";

export type CutPlacement = "coding" | "untranslated_exon" | "intronic" | "outside";

export interface GeneTranscriptExon {
  start: number; // 1-based genomic, inclusive
  end: number;
}

export interface GeneTranscript {
  transcript_id: string;
  name: string | null;
  biotype: string;
  is_canonical: boolean;
  start: number;
  end: number;
  cds_start: number | null; // genomic, lowest coordinate of the translated region
  cds_end: number | null;
  exons: GeneTranscriptExon[];
}

export interface GeneTranscripts {
  gene_id: string;
  gene_symbol: string;
  chromosome: string;
  strand: number;
  start: number;
  end: number;
  transcripts: GeneTranscript[];
}

export interface TranscriptHit {
  transcript_id: string;
  name: string | null;
  biotype: string;
  is_canonical: boolean;
  placement: CutPlacement;
}

export interface CutCoverage {
  gene_symbol: string;
  chromosome: string;
  cut_position: number; // 1-based genomic; the base 5' of the blunt cut
  /** Protein-coding transcripts only, in the order Ensembl returned them. */
  coding_transcripts: TranscriptHit[];
  /** Transcripts of other biotypes, reported but not counted in the verdict. */
  other_transcripts: TranscriptHit[];
  coding_total: number;
  coding_hit: number; // how many have the cut inside their translated sequence
}

/** Parse an Ensembl lookup made with expand=1 into the transcripts of the gene. */
export function parseGeneTranscripts(body: any): GeneTranscripts {
  const transcripts: GeneTranscript[] = (body?.Transcript ?? []).map((t: any) => {
    const exons: GeneTranscriptExon[] = (t.Exon ?? [])
      .map((e: any) => ({ start: Number(e.start), end: Number(e.end) }))
      .sort((a: GeneTranscriptExon, b: GeneTranscriptExon) => a.start - b.start);
    const translation = t.Translation ?? null;
    return {
      transcript_id: String(t.id),
      name: t.display_name ?? null,
      biotype: String(t.biotype ?? "unknown"),
      is_canonical: t.is_canonical === 1,
      start: Number(t.start),
      end: Number(t.end),
      cds_start: translation ? Math.min(Number(translation.start), Number(translation.end)) : null,
      cds_end: translation ? Math.max(Number(translation.start), Number(translation.end)) : null,
      exons,
    };
  });
  return {
    gene_id: String(body?.id ?? ""),
    gene_symbol: String(body?.display_name ?? body?.id ?? ""),
    chromosome: String(body?.seq_region_name ?? ""),
    strand: Number(body?.strand ?? 1),
    start: Number(body?.start ?? 0),
    end: Number(body?.end ?? 0),
    transcripts,
  };
}

/** Where a genomic position falls in one transcript. */
export function placeInTranscript(t: GeneTranscript, position: number): CutPlacement {
  if (position < t.start || position > t.end) return "outside";
  const inExon = t.exons.some((e) => position >= e.start && position <= e.end);
  if (!inExon) return "intronic";
  if (t.cds_start === null || t.cds_end === null) return "untranslated_exon";
  return position >= t.cds_start && position <= t.cds_end ? "coding" : "untranslated_exon";
}

/** Where a cut falls in every transcript of the gene. */
export function coverageAtCut(gene: GeneTranscripts, cutPosition: number): CutCoverage {
  const hit = (t: GeneTranscript): TranscriptHit => ({
    transcript_id: t.transcript_id,
    name: t.name,
    biotype: t.biotype,
    is_canonical: t.is_canonical,
    placement: placeInTranscript(t, cutPosition),
  });
  const coding = gene.transcripts.filter((t) => t.biotype === "protein_coding").map(hit);
  const other = gene.transcripts.filter((t) => t.biotype !== "protein_coding").map(hit);
  return {
    gene_symbol: gene.gene_symbol,
    chromosome: gene.chromosome,
    cut_position: cutPosition,
    coding_transcripts: coding,
    other_transcripts: other,
    coding_total: coding.length,
    coding_hit: coding.filter((t) => t.placement === "coding").length,
  };
}

/**
 * Find the cut a guide makes in a gene span, on either strand.
 *
 * Returns the 1-based genomic coordinate of the base 5' of the blunt cut, which for
 * SpCas9 lies three bases from the PAM. Null when the protospacer is not in the span, or
 * when it occurs more than once and the cut cannot be pinned down.
 *
 * Ensembl serves a gene's span on the gene's strand, so for a minus-strand gene
 * (`geneStrand` -1) the span is the reverse complement of the chromosome and its first
 * base is the highest coordinate. Coordinate and strand are always on the chromosome.
 */
export function findCutInSpan(
  span: string,
  spanStart: number,
  protospacer: string,
  geneStrand: number = 1
): { cut_position: number; strand: "+" | "-" } | null {
  const ref = span.toUpperCase();
  const guide = protospacer.toUpperCase();
  if (!/^[ACGT]{17,24}$/.test(guide)) return null;

  const all = (haystack: string, needle: string): number[] => {
    const out: number[] = [];
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) out.push(at);
    return out;
  };
  const rc = guide
    .split("")
    .reverse()
    .map((b) => ({ A: "T", C: "G", G: "C", T: "A" })[b] ?? "N")
    .join("");

  const forward = all(ref, guide);
  const reverse = all(ref, rc);
  if (forward.length + reverse.length !== 1) return null; // absent, or ambiguous

  // The cut as a boundary in the span: it falls just before index `cut`. On the
  // protospacer's own strand it is three bases from the PAM, which sits 3' of it.
  const cut = forward.length === 1 ? forward[0] + guide.length - 3 : reverse[0] + 3;
  const onSpanForward = forward.length === 1;
  if (geneStrand === -1) {
    // Span index i is chromosome position spanEnd - i; the lower base beside the cut is index `cut`
    const spanEnd = spanStart + ref.length - 1;
    return { cut_position: spanEnd - cut, strand: onSpanForward ? "-" : "+" };
  }
  return { cut_position: spanStart + cut - 1, strand: onSpanForward ? "+" : "-" };
}

/** True when a transcript structure and a gene record describe the same gene. */
export function sameGene(t: TranscriptStructure, gene: GeneTranscripts): boolean {
  return t.gene_id === gene.gene_id || t.gene_symbol === gene.gene_symbol;
}
