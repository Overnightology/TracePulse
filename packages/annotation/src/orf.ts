/**
 * Codon Translation & Open Reading Frame (ORF) Tracking Engine
 *
 * Implements codon translation, indel allele modeling, frame shift detection,
 * and premature termination codon (PTC) identification across predicted indels.
 */

import { NmdPredictor } from "./nmd.js";
import {
  IndelTranslationOutcome,
  TranscriptStructure,
} from "./types.js";

export const STANDARD_GENETIC_CODE: Record<string, string> = {
  // Phenylalanine & Leucine
  TTT: "F", TTC: "F", TTA: "L", TTG: "L",
  // Leucine
  CTT: "L", CTC: "L", CTA: "L", CTG: "L",
  // Isoleucine & Methionine (Start)
  ATT: "I", ATC: "I", ATA: "I", ATG: "M",
  // Valine
  GTT: "V", GTC: "V", GTA: "V", GTG: "V",
  // Serine
  TCT: "S", TCC: "S", TCA: "S", TCG: "S",
  // Proline
  CCT: "P", CCC: "P", CCA: "P", CCG: "P",
  // Threonine
  ACT: "T", ACC: "T", ACA: "T", ACG: "T",
  // Alanine
  GCT: "A", GCC: "A", GCA: "A", GCG: "A",
  // Tyrosine & Stop Codons
  TAT: "Y", TAC: "Y", TAA: "*", TAG: "*",
  // Histidine & Glutamine
  CAT: "H", CAC: "H", CAA: "Q", CAG: "Q",
  // Asparagine & Lysine
  AAT: "N", AAC: "N", AAA: "K", AAG: "K",
  // Aspartic Acid & Glutamic Acid
  GAT: "D", GAC: "D", GAA: "E", GAG: "E",
  // Cysteine, Stop Codon, Tryptophan
  TGT: "C", TGC: "C", TGA: "*", TGG: "W",
  // Arginine
  CGT: "R", CGC: "R", CGA: "R", CGG: "R",
  // Serine & Arginine
  AGT: "S", AGC: "S", AGA: "R", AGG: "R",
  // Glycine
  GGT: "G", GGC: "G", GGA: "G", GGG: "G",
};

/**
 * Translates a nucleotide sequence into an amino acid sequence.
 * Handles RNA (U -> T conversion) and upper-cases input.
 */
export function translateNucleotides(seq: string): string {
  const clean = seq.toUpperCase().replace(/U/g, "T");
  const aaList: string[] = [];

  for (let i = 0; i <= clean.length - 3; i += 3) {
    const codon = clean.substring(i, i + 3);
    const aa = STANDARD_GENETIC_CODE[codon] ?? "X";
    aaList.push(aa);
    if (aa === "*") {
      break; // Stop at first stop codon
    }
  }

  return aaList.join("");
}

/**
 * Simulates the effect of an insertion or deletion indel on a cDNA sequence.
 *
 * @param wtCdna The full-length wild-type cDNA sequence.
 * @param cutSiteCdnaPos 1-indexed cDNA cleavage cut site.
 * @param shift Indel shift in nucleotides (+1, -1, +4, etc.).
 * @param insertionSeq Optional specific sequence to insert (defaults to cut base duplication).
 */
export function simulateIndelOnCdna(
  wtCdna: string,
  cutSiteCdnaPos: number,
  shift: number,
  insertionSeq?: string
): string {
  const cut0 = cutSiteCdnaPos - 1; // 0-indexed position
  if (cut0 < 0 || cut0 > wtCdna.length) {
    throw new RangeError(`Cut site cDNA pos ${cutSiteCdnaPos} outside bounds [1, ${wtCdna.length}]`);
  }

  if (shift === 0) {
    return wtCdna;
  }

  if (shift > 0) {
    // Insertion: default to duplicating the nucleotide adjacent to the cut site.
    // Use the base before the cut when available, otherwise the base at the cut.
    const adjacentIdx = cut0 > 0 ? cut0 - 1 : 0;
    const insertChar = wtCdna[adjacentIdx];
    const inserted = insertionSeq ?? insertChar.repeat(shift);
    return wtCdna.substring(0, cut0) + inserted + wtCdna.substring(cut0);
  }

  // Deletion: remove |shift| nucleotides
  const delCount = Math.abs(shift);
  return wtCdna.substring(0, cut0) + wtCdna.substring(cut0 + delCount);
}

export class OrfTracker {
  private readonly nmdPredictor: NmdPredictor;

  constructor(nmdPredictor?: NmdPredictor) {
    this.nmdPredictor = nmdPredictor ?? new NmdPredictor();
  }

  /**
   * Tracks open reading frame and translates a single indel allele.
   */
  public trackIndelAllele(
    transcript: TranscriptStructure,
    cutSiteCdnaPos: number,
    shift: number,
    efficiency: number = 1.0,
    insertionSeq?: string
  ): IndelTranslationOutcome {
    const shiftStr = shift > 0 ? `+${shift}` : `${shift}`;
    const cdsStart0 = (transcript.cds_start ?? 1) - 1; // 0-indexed CDS start

    // Calculate cut residue index in normal WT frame
    const cutCdsOffset = Math.max(0, cutSiteCdnaPos - (transcript.cds_start ?? 1));
    const cutResidueIndex = Math.floor(cutCdsOffset / 3) + 1;

    // Handle Unedited WT allele (shift = 0)
    if (shift === 0) {
      const wtCds = transcript.cdna_sequence!.substring(cdsStart0, transcript.cds_end!);
      const wtProtein = translateNucleotides(wtCds);

      return {
        shift: 0,
        shift_str: "0",
        kind: "wild_type",
        efficiency,
        is_frameshift: false,
        cut_residue_index: cutResidueIndex,
        mutant_protein_sequence: wtProtein,
        ptc_detected: false,
        ptc_residue_index: null,
        ptc_cdna_pos: null,
        distance_to_last_exon_junction: null,
        nmd_status: "NO_PTC_IN_FRAME",
        nmd_consequence: "FULL_LENGTH_WILD_TYPE",
        molecular_mechanism:
          "Unedited wild-type coding sequence. Retains canonical open reading frame, " +
          "intact domain topology, and full-length protein translation.",
      };
    }

    const isFrameshift = shift % 3 !== 0;

    // Simulate mutated cDNA
    const mutCdna = simulateIndelOnCdna(
      transcript.cdna_sequence!,
      cutSiteCdnaPos,
      shift,
      insertionSeq
    );

    // Translate mutated coding sequence starting from canonical start codon
    const mutCds = mutCdna.substring(cdsStart0);
    const cleanMutCds = mutCds.toUpperCase().replace(/U/g, "T");

    const translatedAAs: string[] = [];
    let ptcResidueIndex: number | null = null;
    let ptcCdnaPos: number | null = null;

    for (let i = 0; i <= cleanMutCds.length - 3; i += 3) {
      const codon = cleanMutCds.substring(i, i + 3);
      const aa = STANDARD_GENETIC_CODE[codon] ?? "X";
      translatedAAs.push(aa);

      if (aa === "*") {
        const codonNum = i / 3 + 1;
        ptcResidueIndex = codonNum;
        // cDNA coordinate of the first nucleotide of the stop codon
        ptcCdnaPos = (transcript.cds_start ?? 1) + i;
        break;
      }
    }

    const mutantProtein = translatedAAs.join("");
    const expectedStopCdna = (transcript.cds_end ?? transcript.cdna_length) - 2 + shift;

    let isPtc = false;
    if (ptcResidueIndex !== null && ptcCdnaPos !== null) {
      isPtc = ptcCdnaPos < expectedStopCdna;
    }

    // Check if PTC was detected
    if (isPtc && ptcResidueIndex !== null && ptcCdnaPos !== null) {
      const nmdPred = this.nmdPredictor.predictNmdFate(transcript, ptcCdnaPos, shift);
      const distToLastJunction = (transcript.last_exon_junction_cdna ?? 0) - ptcCdnaPos;

      return {
        shift,
        shift_str: shiftStr,
        kind: "indel",
        efficiency,
        is_frameshift: isFrameshift,
        cut_residue_index: cutResidueIndex,
        mutant_protein_sequence: mutantProtein,
        ptc_detected: true,
        ptc_residue_index: ptcResidueIndex,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_last_exon_junction: distToLastJunction,
        nmd_status: nmdPred.status,
        nmd_consequence: nmdPred.consequence,
        molecular_mechanism: nmdPred.rationale,
      };
    }

    let mechanism = "";
    if (isFrameshift) {
      if (ptcCdnaPos !== null) {
        mechanism = "Frameshift allele reads past the canonical stop codon (read-through) and extends the protein.";
      } else {
        mechanism = "Frameshift allele does not encounter a stop codon within available transcript sequence.";
      }
    } else {
      mechanism = `In-frame ${shift > 0 ? "insertion" : "deletion"} of ${Math.abs(shift / 3)} amino acid(s). Intact stop codon retained.`;
    }

    // No stop codon encountered (or in-frame edit running to end of construct, or frameshift read-through)
    return {
      shift,
      shift_str: shiftStr,
      kind: "indel",
      efficiency,
      is_frameshift: isFrameshift,
      cut_residue_index: cutResidueIndex,
      mutant_protein_sequence: mutantProtein,
      ptc_detected: false,
      ptc_residue_index: null,
      ptc_cdna_pos: null,
      distance_to_last_exon_junction: null,
      nmd_status: "NO_PTC_IN_FRAME",
      nmd_consequence: "IN_FRAME_ALTERED_PROTEIN",
      molecular_mechanism: mechanism,
    };
  }

  /**
   * Translate an allele written by a donor or a pegRNA.
   *
   * Such an allele is defined by the bases it changes rather than by a length change, so
   * it has no indel shift to be found under and would otherwise be invisible to every
   * consequence drawn from the indel mixture. The edits are applied to the cDNA, the
   * protein is translated from the canonical start, and a premature stop is judged by the
   * same rule as for an indel.
   */
  public trackTemplatedAllele(
    transcript: TranscriptStructure,
    cutSiteCdnaPos: number,
    edits: { cdna_pos: number; ref: string; alt: string }[],
    efficiency: number = 1.0,
    label: string = "Edit"
  ): IndelTranslationOutcome {
    if (!transcript.cdna_sequence) throw new Error("Transcript has no cdna_sequence");
    const cdsStart = transcript.cds_start ?? 1;
    const cutCdsOffset = Math.max(0, cutSiteCdnaPos - cdsStart);
    const cutResidueIndex = Math.floor(cutCdsOffset / 3) + 1;

    // Apply the edits from the 3' end back, so earlier positions keep their coordinates
    let cdna = transcript.cdna_sequence.toUpperCase().replace(/U/g, "T");
    const ordered = [...edits].sort((a, b) => b.cdna_pos - a.cdna_pos);
    let netLengthChange = 0;
    for (const edit of ordered) {
      const at = edit.cdna_pos - 1; // 1-based to 0-based
      if (at < 0 || at > cdna.length) throw new Error(`Edit at cDNA ${edit.cdna_pos} falls outside the transcript`);
      const ref = edit.ref.toUpperCase();
      const alt = edit.alt.toUpperCase();
      if (ref && cdna.substring(at, at + ref.length) !== ref) {
        throw new Error(
          `Edit at cDNA ${edit.cdna_pos} does not match the transcript: expected ${ref}, found ${cdna.substring(at, at + ref.length)}`
        );
      }
      cdna = cdna.substring(0, at) + alt + cdna.substring(at + ref.length);
      netLengthChange += alt.length - ref.length;
    }

    const isFrameshift = netLengthChange % 3 !== 0;
    const mutCds = cdna.substring(cdsStart - 1);
    const translated: string[] = [];
    let ptcResidueIndex: number | null = null;
    let ptcCdnaPos: number | null = null;
    for (let i = 0; i <= mutCds.length - 3; i += 3) {
      const aa = STANDARD_GENETIC_CODE[mutCds.substring(i, i + 3)] ?? "X";
      translated.push(aa);
      if (aa === "*") {
        ptcResidueIndex = i / 3 + 1;
        ptcCdnaPos = cdsStart + i;
        break;
      }
    }
    const mutantProtein = translated.join("");
    const expectedStopCdna = (transcript.cds_end ?? transcript.cdna_length) - 2 + netLengthChange;
    const isPtc = ptcCdnaPos !== null && ptcCdnaPos < expectedStopCdna;

    const base = {
      shift: netLengthChange,
      shift_str: label,
      kind: "templated" as const,
      efficiency,
      is_frameshift: isFrameshift,
      cut_residue_index: cutResidueIndex,
      mutant_protein_sequence: mutantProtein,
    };

    if (isPtc && ptcResidueIndex !== null && ptcCdnaPos !== null) {
      const nmdPred = this.nmdPredictor.predictNmdFate(transcript, ptcCdnaPos, netLengthChange);
      return {
        ...base,
        ptc_detected: true,
        ptc_residue_index: ptcResidueIndex,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_last_exon_junction: (transcript.last_exon_junction_cdna ?? 0) - ptcCdnaPos,
        nmd_status: nmdPred.status,
        nmd_consequence: nmdPred.consequence,
        molecular_mechanism: nmdPred.rationale,
      };
    }

    const changed = edits.length === 1 ? "one base" : `${edits.length} bases`;
    return {
      ...base,
      ptc_detected: false,
      ptc_residue_index: null,
      ptc_cdna_pos: null,
      distance_to_last_exon_junction: null,
      nmd_status: "NO_PTC_IN_FRAME",
      nmd_consequence: isFrameshift ? "TRUNCATED_PROTEIN_EXPRESSED" : "IN_FRAME_ALTERED_PROTEIN",
      molecular_mechanism: isFrameshift
        ? `${label} changes the length of the coding sequence by ${netLengthChange} nt, which shifts the reading frame.`
        : `${label} rewrites ${changed} without changing the reading frame; the protein stays full length with the substituted residues.`,
    };
  }

  /**
   * Translates a full mixture of predicted indel efficiencies from Sanger deconvolution.
   */
  public translateIndelMixture(
    transcript: TranscriptStructure,
    cutSiteCdnaPos: number,
    rawEfficiencies: Record<string, number>
  ): IndelTranslationOutcome[] {
    const entries = Object.entries(rawEfficiencies);
    if (entries.length === 0) {
      // Default to WT
      return [this.trackIndelAllele(transcript, cutSiteCdnaPos, 0, 1.0)];
    }

    // Sort by efficiency descending
    const sortedEntries = entries
      .map(([k, eff]) => ({ shift: parseInt(k, 10), shiftStr: k, efficiency: eff }))
      .filter((e) => !isNaN(e.shift) && e.efficiency > 0.001)
      .sort((a, b) => b.efficiency - a.efficiency);

    return sortedEntries.map((e) =>
      this.trackIndelAllele(transcript, cutSiteCdnaPos, e.shift, e.efficiency)
    );
  }
}
