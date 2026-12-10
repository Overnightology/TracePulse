import type { GeneTranscripts } from "@tracepulse/annotation";
import type { AnalysisRecord, SequenceFeature, SequenceTrack } from "./contract.js";

/** Bases of genome kept on each side of the cut: room to place primers outside the current amplicon. */
export const GENOMIC_FLANK = 500;

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
const rc = (s: string): string => s.toUpperCase().split("").reverse().map((c) => COMPLEMENT[c] ?? "N").join("");

function matches(haystack: string, needle: string): number[] {
  const out: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) out.push(at);
  return out;
}

/** The genome around the cut, 5'→3' on the gene's strand, with the analysis's features placed on it. */
export interface GenomicRegion {
  gene_symbol: string;
  chromosome: string;
  start: number; // 1-based, inclusive
  end: number;
  strand: 1 | -1;
  sequence: string;
  features: SequenceFeature[];
}

/**
 * Cut a window of `flank` bases each side of the cut out of the gene's genomic span.
 *
 * The span comes from Ensembl in the gene's orientation, so on a minus-strand gene it is
 * the reverse complement of the chromosome. The guide must match the span exactly once;
 * otherwise the cut cannot be placed and there is no region.
 */
export function regionFromSpan(
  record: AnalysisRecord,
  gene: GeneTranscripts,
  span: string,
  spanStart: number,
  flank: number = GENOMIC_FLANK
): GenomicRegion | null {
  const ref = span.toUpperCase();
  const hit = record.core.guide_hit;
  const guide = hit.guide.toUpperCase();
  const fwd = matches(ref, guide);
  const rev = matches(ref, rc(guide));
  if (fwd.length + rev.length !== 1) return null;

  // Read coordinates are boundaries between bases; map them onto the span.
  const protoStart = fwd.length === 1 ? fwd[0] : rev[0];
  const sameOrientation = (fwd.length === 1) === (hit.strand === "+");
  const toSpan = (i: number) =>
    sameOrientation ? protoStart + (i - hit.protospacer_start) : protoStart + hit.protospacer_end - i;
  const interval = (a: number, b: number): [number, number] => {
    const [x, y] = [toSpan(a), toSpan(b)];
    return x <= y ? [x, y] : [y, x];
  };

  const cut = toSpan(hit.cut_index);
  const lo = Math.max(0, cut - flank);
  const hi = Math.min(ref.length, cut + flank);
  const strandOf = (s: "+" | "-") => ((s === "+") === sameOrientation ? 1 : -1);

  const features: SequenceFeature[] = [];
  const add = (id: string, kind: SequenceFeature["kind"], [a, b]: [number, number], strand: 1 | -1 | 0, label: string) => {
    if (kind === "cut") {
      if (a >= lo && a <= hi) features.push({ id, kind, start: a - lo, end: a - lo, strand, label });
      return;
    }
    const start = Math.max(0, a - lo);
    const end = Math.min(hi - lo, b - lo);
    if (end > start) features.push({ id, kind, start, end, strand, label });
  };

  const readLength = record.core.reference.base_calls.length;
  add("amplicon", "amplicon", interval(0, readLength), 0, "Current amplicon");
  const spanEnd = spanStart + ref.length - 1;
  const transcript = gene.transcripts.find((t) => t.transcript_id === record.target?.transcript_id);
  transcript?.exons.forEach((e, i) => {
    const [a, b] = gene.strand === -1 ? [spanEnd - e.end, spanEnd - e.start + 1] : [e.start - spanStart, e.end - spanStart + 1];
    add(`exon-${i + 1}`, "exon", [a, b], 1, `Exon ${i + 1}`);
  });
  const hit2 = record.core.guide_hit_2;
  add("guide", "guide", interval(hit.protospacer_start, hit.protospacer_end), strandOf(hit.strand), hit2 ? "sgRNA 1" : "sgRNA");
  add("pam", "pam", interval(hit.pam_start, hit.pam_start + 3), strandOf(hit.strand), "PAM");
  add("cut", "cut", [cut, cut], 0, "Cut");
  if (hit2) {
    add("guide-2", "guide", interval(hit2.protospacer_start, hit2.protospacer_end), strandOf(hit2.strand), "sgRNA 2");
    add("pam-2", "pam", interval(hit2.pam_start, hit2.pam_start + 3), strandOf(hit2.strand), "PAM");
    const cut2 = toSpan(hit2.cut_index);
    add("cut-2", "cut", [cut2, cut2], 0, "Cut 2");
  }

  const [start, end] = gene.strand === -1 ? [spanEnd - (hi - 1), spanEnd - lo] : [spanStart + lo, spanStart + hi - 1];
  return {
    gene_symbol: gene.gene_symbol,
    chromosome: gene.chromosome,
    start,
    end,
    strand: gene.strand === -1 ? -1 : 1,
    sequence: ref.slice(lo, hi),
    features,
  };
}

export function genomicTrack(region: GenomicRegion): SequenceTrack {
  const n = (x: number) => x.toLocaleString("en-US");
  return {
    kind: "dna",
    name: `${region.gene_symbol} · chr${region.chromosome}:${n(region.start)}–${n(region.end)} (${region.strand === 1 ? "+" : "−"} strand)`,
    sequence: region.sequence,
    features: region.features,
    translation: null,
  };
}
