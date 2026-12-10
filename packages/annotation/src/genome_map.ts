import { TranscriptStructure } from "./types.js";

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };

export function reverseComplement(seq: string): string {
  let rc = "";
  for (let i = seq.length - 1; i >= 0; i--) {
    rc += COMPLEMENT[seq[i].toUpperCase()] || "N";
  }
  return rc;
}

export interface ReadMapping {
  orientation: "same" | "reverse";
  genomic_offset: number;
  read_length: number;
}

/**
 * Place a read on the transcript's genomic span.
 *
 * The anchor is taken from the read and looked for in the span, not the other way round:
 * a read covers a few hundred bases somewhere in the gene and usually nowhere near the
 * transcript's 5' end, so anchoring on the start of the span would only ever map a read
 * that happened to cover it. Several anchors across the read are tried, so a miscalled
 * base or an edited position at one of them does not lose the mapping, and an anchor that
 * matches the span more than once is skipped rather than guessed at.
 */
export function mapReadToTranscript(readSeq: string, t: TranscriptStructure, anchorLength: number = 24): ReadMapping | null {
  if (!t.genomic_sequence || t.genomic_sequence.length < anchorLength) return null;
  const read = readSeq.toUpperCase();
  const ref = t.genomic_sequence.toUpperCase();
  if (read.length < anchorLength) return null;
  // Anchors spread across the read, skipping the noisy first and last stretch when the
  // read is long enough to afford it.
  const margin = read.length > 4 * anchorLength ? Math.floor(read.length * 0.08) : 0;
  const first = margin;
  const last = read.length - anchorLength - margin;
  const positions: number[] = [];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const at = Math.round(first + ((last - first) * i) / steps);
    if (at >= 0 && at <= read.length - anchorLength && !positions.includes(at)) positions.push(at);
  }
  if (!positions.includes(0)) positions.push(0); // a short read, or one that starts at the span

  const uniqueIndexOf = (haystack: string, needle: string): number => {
    const at = haystack.indexOf(needle);
    if (at === -1) return -1;
    return haystack.indexOf(needle, at + 1) === -1 ? at : -1;
  };

  for (const at of positions) {
    const anchor = read.slice(at, at + anchorLength);
    if (!/^[ACGT]+$/.test(anchor)) continue;

    const forward = uniqueIndexOf(ref, anchor);
    if (forward !== -1) {
      return { orientation: "same", genomic_offset: forward - at, read_length: read.length };
    }

    // The same anchor read from the other strand, for a read taken with the reverse primer
    const reverse = uniqueIndexOf(ref, reverseComplement(anchor));
    if (reverse !== -1) {
      // The read position `at` sits at the 3' end of the matched stretch on the span
      const atFromReadEnd = read.length - 1 - at;
      return {
        orientation: "reverse",
        genomic_offset: reverse + anchorLength - 1 - atFromReadEnd,
        read_length: read.length,
      };
    }
  }
  return null;
}

export function readIndexToGenomic(m: ReadMapping, readIndex: number): number {
  if (m.orientation === "same") {
    return m.genomic_offset + readIndex;
  }
  const rcIndex = m.read_length - 1 - readIndex;
  return m.genomic_offset + rcIndex;
}

/** 1-based chromosome position of a read base, or null when the transcript has no coordinates. */
export function readIndexToChromosome(t: TranscriptStructure, m: ReadMapping, readIndex: number): number | null {
  return genomicOffsetToChromosome(t, readIndexToGenomic(m, readIndex));
}

/** 1-based chromosome position of an offset along the transcript's genomic span, or null when it has no coordinates. */
export function genomicOffsetToChromosome(t: TranscriptStructure, offset: number): number | null {
  if (t.genomic_start === undefined || t.genomic_end === undefined) return null;
  return t.strand === 1 ? t.genomic_start + offset : t.genomic_end - offset;
}

export function readCutToGenomic(m: ReadMapping, cutIndex: number): number {
  if (m.orientation === "same") {
    return m.genomic_offset + cutIndex;
  }
  // If cutIndex is the first base 3' of the cut in the read:
  // e.g. read_length=100. cutIndex=20. So read[0..19] is 5' of cut.
  // In the reverse read, this corresponds to rc[80..99]. The cut is at rc 80.
  // First base 3' of the cut in rc is index 80.
  const rcCutIndex = m.read_length - cutIndex;
  return m.genomic_offset + rcCutIndex;
}

export function genomicToCdna(t: TranscriptStructure, genomicIndex: number): number | null {
  for (const e of t.exons) {
    if (e.genomic_offset_start !== undefined && e.genomic_offset_end !== undefined) {
      if (genomicIndex >= e.genomic_offset_start && genomicIndex < e.genomic_offset_end) {
        return e.cdna_start + (genomicIndex - e.genomic_offset_start);
      }
    }
  }
  return null;
}

export function hgvsCdnaPosition(t: TranscriptStructure, cdnaPos: number): string {
  if (t.cds_start === null || t.cds_end === null) return `c.${cdnaPos}`;
  if (cdnaPos < t.cds_start) {
    return `c.${cdnaPos - t.cds_start}`;
  }
  if (cdnaPos > t.cds_end) {
    return `c.*${cdnaPos - t.cds_end}`;
  }
  return `c.${cdnaPos - t.cds_start + 1}`;
}

export interface SubstitutionEffect {
  hgvs_c: string;
  hgvs_p: string | null;
  ref_codon: string | null;
  alt_codon: string | null;
  effect: "SYNONYMOUS" | "MISSENSE" | "NONSENSE" | "STOP_LOST" | "START_LOST" | "UTR";
}

const GENETIC_CODE: Record<string, string> = {
  ATA: "Ile", ATC: "Ile", ATT: "Ile", ATG: "Met",
  ACA: "Thr", ACC: "Thr", ACG: "Thr", ACT: "Thr",
  AAC: "Asn", AAT: "Asn", AAA: "Lys", AAG: "Lys",
  AGC: "Ser", AGT: "Ser", AGA: "Arg", AGG: "Arg",
  CTA: "Leu", CTC: "Leu", CTG: "Leu", CTT: "Leu",
  CCA: "Pro", CCC: "Pro", CCG: "Pro", CCT: "Pro",
  CAC: "His", CAT: "His", CAA: "Gln", CAG: "Gln",
  CGA: "Arg", CGC: "Arg", CGG: "Arg", CGT: "Arg",
  GTA: "Val", GTC: "Val", GTG: "Val", GTT: "Val",
  GCA: "Ala", GCC: "Ala", GCG: "Ala", GCT: "Ala",
  GAC: "Asp", GAT: "Asp", GAA: "Glu", GAG: "Glu",
  GGA: "Gly", GGC: "Gly", GGG: "Gly", GGT: "Gly",
  TCA: "Ser", TCC: "Ser", TCG: "Ser", TCT: "Ser",
  TTC: "Phe", TTT: "Phe", TTA: "Leu", TTG: "Leu",
  TAC: "Tyr", TAT: "Tyr", TAA: "Ter", TAG: "Ter", TGA: "Ter",
  TGC: "Cys", TGT: "Cys", TGG: "Trp",
};

export function describeSubstitutions(t: TranscriptStructure, subs: { cdnaPos: number; alt: string }[]): SubstitutionEffect[] {
  // Group substitutions by codon
  const byCodon: Record<number, { cdnaPos: number; alt: string }[]> = {};
  const utrs: SubstitutionEffect[] = [];

  for (const sub of subs) {
    if (t.cds_start === null || t.cds_end === null || sub.cdnaPos < t.cds_start || sub.cdnaPos > t.cds_end) {
      utrs.push({
        hgvs_c: `${hgvsCdnaPosition(t, sub.cdnaPos)}${t.cdna_sequence![sub.cdnaPos - 1]}>${sub.alt}`,
        hgvs_p: null, ref_codon: null, alt_codon: null, effect: "UTR",
      });
      continue;
    }
    const offset = sub.cdnaPos - t.cds_start;
    const codonIndex = Math.floor(offset / 3);
    if (!byCodon[codonIndex]) byCodon[codonIndex] = [];
    byCodon[codonIndex].push(sub);
  }

  const effects: SubstitutionEffect[] = [...utrs];

  for (const [codonStr, codonSubs] of Object.entries(byCodon)) {
    const codonIndex = parseInt(codonStr, 10);
    const start = t.cds_start! - 1 + codonIndex * 3;
    const refCodon = t.cdna_sequence!.slice(start, start + 3).toUpperCase();
    const altCodonArr = refCodon.split("");
    const hgvsCParts = [];
    codonSubs.sort((a, b) => a.cdnaPos - b.cdnaPos);
    for (const sub of codonSubs) {
      altCodonArr[sub.cdnaPos - t.cds_start! - codonIndex * 3] = sub.alt;
      hgvsCParts.push(`${hgvsCdnaPosition(t, sub.cdnaPos)}${t.cdna_sequence![sub.cdnaPos - 1]}>${sub.alt}`);
    }
    const altCodon = altCodonArr.join("");
    const hgvs_c = hgvsCParts.length > 1 ? `c.[${hgvsCParts.map(p => p.slice(2)).join(";")}]` : hgvsCParts[0];
    const refAa = GENETIC_CODE[refCodon] || "Xaa";
    const altAa = GENETIC_CODE[altCodon] || "Xaa";

    let effect: SubstitutionEffect["effect"] = "MISSENSE";
    let hgvs_p = `p.(${refAa}${codonIndex + 1}${altAa})`;
    if (refAa === altAa) {
      effect = "SYNONYMOUS";
      hgvs_p = `p.(${refAa}${codonIndex + 1}=)`;
    } else if (altAa === "Ter") {
      effect = "NONSENSE";
    } else if (refAa === "Ter") {
      effect = "STOP_LOST";
      hgvs_p = `p.(${refAa}${codonIndex + 1}${altAa}ext*?)`;
    } else if (codonIndex === 0 && refAa === "Met") {
      effect = "START_LOST";
      hgvs_p = `p.(${refAa}1?)`;
    }

    effects.push({ hgvs_c, hgvs_p, ref_codon: refCodon, alt_codon: altCodon, effect });
  }

  return effects;
}
