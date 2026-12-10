import { mapReadToTranscript, translateNucleotides, type TranscriptStructure, type UniProtFeature } from "@tracepulse/annotation";
import type { AnalysisRecord, RecordSample, SequenceFeature, SequenceTrack } from "./contract.js";

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
const rc = (s: string): string => s.toUpperCase().split("").reverse().map((c) => COMPLEMENT[c] ?? "N").join("");

export function ampliconTrack(record: AnalysisRecord, sample: RecordSample | null, transcript: TranscriptStructure | null): SequenceTrack {
  const { guide_hit: hit, reference, hdr_design } = record.core;
  const seq = reference.base_calls.toUpperCase();
  const strand = hit.strand === "+" ? 1 : -1;
  const features: SequenceFeature[] = [
    { id: "guide", kind: "guide", start: hit.protospacer_start, end: hit.protospacer_end, strand, label: "sgRNA" },
    { id: "pam", kind: "pam", start: hit.pam_start, end: hit.pam_start + 3, strand, label: "PAM" },
    { id: "cut", kind: "cut", start: hit.cut_index, end: hit.cut_index, strand: 0, label: "Cut" },
  ];
  const hit2 = record.core.guide_hit_2;
  if (hit2) {
    const strand2 = hit2.strand === "+" ? 1 : -1;
    features[0].label = "sgRNA 1";
    features.push(
      { id: "guide-2", kind: "guide", start: hit2.protospacer_start, end: hit2.protospacer_end, strand: strand2, label: "sgRNA 2" },
      { id: "pam-2", kind: "pam", start: hit2.pam_start, end: hit2.pam_start + 3, strand: strand2, label: "PAM" },
      { id: "cut-2", kind: "cut", start: hit2.cut_index, end: hit2.cut_index, strand: 0, label: "Cut 2" },
    );
  }
  const be = record.settings.base_editor;
  if (record.mode === "BASE_EDITING" && be) {
    const idx = (p: number) => (hit.strand === "+" ? hit.protospacer_start + p - 1 : hit.protospacer_end - p);
    const a = idx(be.window_start);
    const b = idx(be.window_end);
    features.push({ id: "window", kind: "window", start: Math.min(a, b), end: Math.max(a, b) + 1, strand, label: `Window ${be.window_start}–${be.window_end}` });
  }
  if ((record.mode === "HDR" || record.mode === "PRIME_EDITING") && hdr_design) {
    hdr_design.intended_edits.forEach((e, i) =>
      features.push({
        id: `edit-${i}`, kind: "edit", start: e.reference_index, end: e.reference_index + Math.max(1, e.ref.length), strand: 0,
        label: e.ref.length === 1 && e.alt.length === 1 ? `${e.ref}>${e.alt}` : e.alt.length >= e.ref.length ? `ins ${e.alt.length - e.ref.length} nt` : `del ${e.ref.length - e.alt.length} nt`,
      })
    );
  }
  if (transcript) {
    const m = mapReadToTranscript(seq, transcript);
    if (m) {
      for (const exon of transcript.exons) {
        if (exon.genomic_offset_start === undefined || exon.genomic_offset_end === undefined) continue;
        const [lo, hi] = m.orientation === "same"
          ? [exon.genomic_offset_start - m.genomic_offset, exon.genomic_offset_end - m.genomic_offset]
          : [m.genomic_offset + m.read_length - exon.genomic_offset_end, m.genomic_offset + m.read_length - exon.genomic_offset_start];
        const start = Math.max(0, lo);
        const end = Math.min(seq.length, hi);
        if (end > start) features.push({ id: `exon-${exon.exon_number}`, kind: "exon", start, end, strand: m.orientation === "same" ? 1 : -1, label: `Exon ${exon.exon_number}` });
      }
    }
  }
  void sample;
  return { kind: "dna", name: `Amplicon · ${reference.file_name ?? "reference"}`, sequence: seq, features, translation: null };
}

export function transcriptTrack(transcript: TranscriptStructure, cutCdna: number | null, guide: string): SequenceTrack {
  const cdna = transcript.cdna_sequence!.toUpperCase();
  const features: SequenceFeature[] = transcript.exons.map((e) => ({
    id: `exon-${e.exon_number}`, kind: "exon", start: e.cdna_start - 1, end: e.cdna_end, strand: 1, label: `Exon ${e.exon_number}`,
  }));
  features.push({ id: "cds", kind: "cds", start: transcript.cds_start! - 1, end: transcript.cds_end!, strand: 1, label: "CDS" });
  const g = guide.toUpperCase();
  const fwd = cdna.indexOf(g);
  const rev = cdna.indexOf(rc(g));
  if (fwd >= 0) features.push({ id: "guide", kind: "guide", start: fwd, end: fwd + g.length, strand: 1, label: "sgRNA" });
  else if (rev >= 0) features.push({ id: "guide", kind: "guide", start: rev, end: rev + g.length, strand: -1, label: "sgRNA" });
  if (cutCdna !== null) features.push({ id: "cut", kind: "cut", start: cutCdna - 1, end: cutCdna - 1, strand: 0, label: "Cut" });
  return {
    kind: "dna",
    name: `${transcript.gene_symbol} · ${transcript.transcript_id}`,
    sequence: cdna,
    features,
    translation: { start: transcript.cds_start! - 1, end: transcript.cds_end! },
  };
}

export function proteinTrack(
  name: string,
  sequence: string,
  uniprotFeatures: UniProtFeature[],
  cutResidue: number | null,
  ptcResidue: number | null
): SequenceTrack {
  const features: SequenceFeature[] = uniprotFeatures.map((f, i) => ({
    id: `domain-${i}`, kind: "domain", start: f.start - 1, end: f.end, strand: 0, label: f.description || f.type,
  }));
  if (cutResidue !== null) features.push({ id: "cut-res", kind: "residue", start: cutResidue - 1, end: cutResidue, strand: 0, label: `Cut ${cutResidue}` });
  if (ptcResidue !== null) features.push({ id: "ptc-res", kind: "residue", start: ptcResidue - 1, end: ptcResidue, strand: 0, label: `Stop ${ptcResidue}` });
  return { kind: "protein", name, sequence, features, translation: null };
}

export function ensemblProtein(transcript: TranscriptStructure): string {
  return (transcript.protein_sequence ?? translateNucleotides(transcript.cdna_sequence!.slice(transcript.cds_start! - 1, transcript.cds_end!))).replace(/\*$/, "");
}
