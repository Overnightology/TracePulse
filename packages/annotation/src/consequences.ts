/**
 * Biological consequences of base-editing and HDR edits located on the Sanger read.
 */

import { describeSubstitutions, genomicToCdna, hgvsCdnaPosition, readIndexToGenomic, ReadMapping } from "./genome_map.js";
import { regionAtOffset } from "./regulation.js";
import { TranscriptStructure } from "./types.js";
import type { KnownVariant } from "./variants.js";

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
const EDITOR_SOURCE: Record<"CBE" | "ABE", string> = { CBE: "C", ABE: "A" };
const EDITOR_PRODUCT: Record<"CBE" | "ABE", string> = { CBE: "T", ABE: "G" };

export interface GuideHitLike { strand: "+" | "-" }
export interface BaseEditPositionLike { reference_index: number; converted_fraction: number; is_source_base: boolean; in_window: boolean; protospacer_position: number }
export interface BaseEditLike { editor: "CBE" | "ABE"; positions: BaseEditPositionLike[] }
export interface HdrDesignLike { intended_edits: { reference_index: number; ref: string; alt: string }[] }

export interface EditConsequence {
  kind: "SUBSTITUTION" | "INSERTION" | "DELETION" | "DELINS";
  location: "CDS" | "UTR" | "INTRONIC" | "PROMOTER" | "UPSTREAM" | "DOWNSTREAM" | "UNMAPPED";
  read_index: number;
  cdna_pos: number | null;
  fraction: number;
  hgvs_c: string | null;
  hgvs_p: string | null;
  effect: string | null;
  label: string;
  known_variants?: KnownVariant[]; // dbSNP/ClinVar variants at this position, when looked up
}

const complementBase = (b: string): string => COMPLEMENT[b.toUpperCase()] ?? "N";

function toTranscriptStrand(readPlusBase: string, m: ReadMapping): string {
  return m.orientation === "same" ? readPlusBase.toUpperCase() : complementBase(readPlusBase);
}

/**
 * The HGVS c. position of a base outside the exons, counted the way HGVS counts it: upstream
 * of the transcript the 5' numbering continues (c.-N), past it the 3' numbering does (c.*N),
 * and in an intron from the nearer exon boundary (c.N+k, c.N-k).
 */
function hgvsOutsideExons(t: TranscriptStructure, offset: number): string | null {
  const { kind, distance } = regionAtOffset(t, offset);
  if ((kind === "PROMOTER" || kind === "UPSTREAM") && distance !== null) {
    return t.cds_start === null ? `c.-${distance}` : hgvsCdnaPosition(t, 1 - distance);
  }
  if (kind === "DOWNSTREAM" && distance !== null) return hgvsCdnaPosition(t, t.cdna_length + distance);
  if (kind !== "INTRONIC") return null;
  const exons = t.exons.filter((e) => e.genomic_offset_start !== undefined && e.genomic_offset_end !== undefined);
  const before = exons.filter((e) => e.genomic_offset_end! <= offset).at(-1);
  const after = exons.find((e) => e.genomic_offset_start! > offset);
  if (!before || !after) return null;
  const fromBefore = offset - (before.genomic_offset_end! - 1);
  const toAfter = after.genomic_offset_start! - offset;
  return fromBefore <= toAfter
    ? `${hgvsCdnaPosition(t, before.cdna_end)}+${fromBefore}`
    : `${hgvsCdnaPosition(t, after.cdna_start)}-${toAfter}`;
}

/** Where an edit outside the exons lies, named as the cut's region is. */
function outsideLocation(t: TranscriptStructure, offset: number): EditConsequence["location"] {
  const { kind } = regionAtOffset(t, offset);
  return kind === "EXONIC" ? "UNMAPPED" : kind;
}

function substitution(
  t: TranscriptStructure,
  m: ReadMapping,
  readIndex: number,
  readPlusRef: string,
  readPlusAlt: string,
  fraction: number,
  label: string
): EditConsequence {
  const offset = readIndexToGenomic(m, readIndex);
  const cdnaPos = genomicToCdna(t, offset);
  if (cdnaPos === null) {
    const position = hgvsOutsideExons(t, offset);
    const change = `${toTranscriptStrand(readPlusRef, m)}>${toTranscriptStrand(readPlusAlt, m)}`;
    return {
      kind: "SUBSTITUTION",
      location: outsideLocation(t, offset),
      read_index: readIndex,
      cdna_pos: null,
      fraction,
      hgvs_c: position === null ? null : `${position}${change}`,
      hgvs_p: null,
      effect: null,
      label,
    };
  }
  const [eff] = describeSubstitutions(t, [{ cdnaPos, alt: toTranscriptStrand(readPlusAlt, m) }]);
  return {
    kind: "SUBSTITUTION",
    location: eff.effect === "UTR" ? "UTR" : "CDS",
    read_index: readIndex,
    cdna_pos: cdnaPos,
    fraction,
    hgvs_c: eff.hgvs_c,
    hgvs_p: eff.hgvs_p,
    effect: eff.effect,
    label,
  };
}

/** One consequence per converted position with fraction >= minFraction. */
export function baseEditConsequences(
  t: TranscriptStructure,
  m: ReadMapping,
  hit: GuideHitLike,
  be: BaseEditLike,
  minFraction = 0.1
): EditConsequence[] {
  const onRead = (base: string) => (hit.strand === "+" ? base : complementBase(base));
  const readRef = onRead(EDITOR_SOURCE[be.editor]);
  const readAlt = onRead(EDITOR_PRODUCT[be.editor]);
  return be.positions
    .filter((p) => p.is_source_base && p.converted_fraction >= minFraction)
    .map((p) =>
      substitution(t, m, p.reference_index, readRef, readAlt, p.converted_fraction, `${p.in_window ? "Target" : "Bystander"} position ${p.protospacer_position}`)
    );
}

/**
 * The converted positions as edits on the transcript, for translating the edited protein.
 *
 * Same filtering and same strand reasoning as baseEditConsequences: the editor works on the
 * protospacer strand, so its product is complemented when the guide runs on the minus
 * strand, and again when the read itself maps to the transcript in reverse. The reference
 * base is read from the transcript so the caller can check its edits land where it thinks.
 *
 * Positions outside the transcript's exons have no cDNA coordinate and are left out.
 */
export function baseEditCdnaEdits(
  t: TranscriptStructure,
  m: ReadMapping,
  hit: GuideHitLike,
  be: BaseEditLike,
  minFraction = 0.1
): { cdna_pos: number; ref: string; alt: string }[] {
  if (!t.cdna_sequence) return [];
  const product = EDITOR_PRODUCT[be.editor];
  const readAlt = hit.strand === "+" ? product : complementBase(product);
  const alt = toTranscriptStrand(readAlt, m);
  const cdna = t.cdna_sequence.toUpperCase();
  return be.positions
    .filter((p) => p.is_source_base && p.converted_fraction >= minFraction)
    .map((p) => {
      const cdnaPos = genomicToCdna(t, readIndexToGenomic(m, p.reference_index));
      if (cdnaPos === null || cdnaPos < 1 || cdnaPos > cdna.length) return null;
      return { cdna_pos: cdnaPos, ref: cdna[cdnaPos - 1], alt };
    })
    .filter((e): e is { cdna_pos: number; ref: string; alt: string } => e !== null);
}

/** Consequences of each intended donor edit. */
export function hdrConsequences(
  t: TranscriptStructure,
  m: ReadMapping,
  design: HdrDesignLike,
  hdrFraction: number,
  label = "Donor edit"
): EditConsequence[] {
  return design.intended_edits.map((edit) => {
    if (edit.ref.length === 1 && edit.alt.length === 1) {
      return substitution(t, m, edit.reference_index, edit.ref, edit.alt, hdrFraction, label);
    }
    const net = edit.alt.length - edit.ref.length;
    const kind: EditConsequence["kind"] = edit.ref.length === 0 ? "INSERTION" : edit.alt.length === 0 ? "DELETION" : "DELINS";
    const offset = readIndexToGenomic(m, edit.reference_index);
    const cdnaPos = genomicToCdna(t, offset);
    const inCds = cdnaPos !== null && t.cds_start !== null && t.cds_end !== null && cdnaPos >= t.cds_start && cdnaPos <= t.cds_end;
    const position = cdnaPos === null ? hgvsOutsideExons(t, offset) : hgvsCdnaPosition(t, cdnaPos);
    return {
      kind,
      location: cdnaPos === null ? outsideLocation(t, offset) : inCds ? "CDS" : "UTR",
      read_index: edit.reference_index,
      cdna_pos: cdnaPos,
      fraction: hdrFraction,
      hgvs_c: position === null ? null : `${position} ${kind.toLowerCase()} ${net >= 0 ? "+" : ""}${net} nt`,
      hgvs_p: inCds ? (net % 3 === 0 ? "p.(in-frame)" : "p.(frameshift)") : null,
      effect: inCds ? (net % 3 === 0 ? "IN_FRAME" : "FRAMESHIFT") : null,
      label,
    };
  });
}

/**
 * Locates the SpCas9 cut site for a guide in the transcript cDNA (either strand, NGG PAM required).
 * Returns the 1-indexed cDNA position of the first nucleotide 3' of the blunt cut.
 */
export function findGuideCutInCdna(t: TranscriptStructure, guideRna: string): number {
  if (!t.cdna_sequence) throw new Error("Transcript has no cdna_sequence");
  const cdna = t.cdna_sequence.toUpperCase();
  const guide = guideRna.toUpperCase().replace(/U/g, "T");
  const rcGuide = guide.split("").reverse().map((c) => COMPLEMENT[c] ?? "N").join("");
  const fwdIdx = cdna.indexOf(guide);
  if (fwdIdx !== -1) {
    const pamStart = fwdIdx + guide.length;
    if (cdna[pamStart + 1] === "G" && cdna[pamStart + 2] === "G") return pamStart - 3 + 1;
  }
  const revIdx = cdna.indexOf(rcGuide);
  if (revIdx >= 3 && cdna[revIdx - 3] === "C" && cdna[revIdx - 2] === "C") return revIdx + 3 + 1;
  throw new Error(`Guide RNA ${guideRna} with valid PAM not found in transcript cDNA.`);
}
