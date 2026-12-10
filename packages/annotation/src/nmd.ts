/**
 * Nonsense-Mediated Decay (NMD) 50-55 nt Rule Engine
 *
 * Implements biophysical NMD prediction for CRISPR-induced indels and premature stop codons.
 *
 * The 50-55 nt Rule:
 * In mammalian mRNAs, pre-mRNA splicing deposits Exon Junction Complexes (EJCs) ~20-24 nt
 * upstream of each exon-exon junction. During the pioneer round of translation:
 * 1. If a Premature Termination Codon (PTC) is located > 50-55 nt UPSTREAM of the 3'-most
 *    (last) exon-exon junction, at least one downstream EJC remains intact on the transcript.
 *    The terminating ribosome complexes with UPF1 and SMG1 (SURF complex) and interacts with
 *    UPF2/UPF3 on the downstream EJC, triggering rapid phosphorylation of UPF1 and endonucleolytic
 *    degradation of the transcript (NMD_TRIGGERED -> MESSENGER_RNA_DEGRADATION).
 * 2. If the PTC is located within the LAST EXON or within <= 50 nt of the 3'-most junction,
 *    the terminating ribosome dislodges all EJCs or no EJCs exist downstream. The transcript
 *    escapes surveillance (NMD_ESCAPE -> TRUNCATED_PROTEIN_EXPRESSED), which can lead to
 *    dominant-negative truncated proteins or residual hypomorphic function.
 */

import { NmdConsequence, NmdPrediction, NmdStatus, TranscriptStructure } from "./types.js";

export interface NmdRuleThresholds {
  escapeThresholdNt?: number;    // default: 50 nt
  triggerThresholdNt?: number;   // default: 55 nt
  startProximalNt?: number;      // default: 150 nt (PTC this close to the AUG may escape via re-initiation)
}

export class NmdPredictor {
  private readonly escapeThreshold: number;
  private readonly triggerThreshold: number;
  private readonly startProximalThreshold: number;

  constructor(thresholds: NmdRuleThresholds = {}) {
    this.escapeThreshold = thresholds.escapeThresholdNt ?? 50;
    this.triggerThreshold = thresholds.triggerThresholdNt ?? 55;
    this.startProximalThreshold = thresholds.startProximalNt ?? 150;
  }

  /**
   * Evaluates NMD fate for a premature termination codon (PTC) located at a given cDNA position.
   */
  public predictNmdFate(
    transcript: TranscriptStructure,
    ptcCdnaPos: number,
    shift: number = 0
  ): NmdPrediction {
    const lastJunction = transcript.last_exon_junction_cdna;
    const distanceToLastJunction = (lastJunction ?? 0) - ptcCdnaPos;

    // Start-proximal PTCs can escape NMD through downstream translation re-initiation
    const distanceFromStart = ptcCdnaPos - (transcript.cds_start ?? 1);
    if (distanceFromStart < this.startProximalThreshold) {
      return {
        shift,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_junction: distanceToLastJunction,
        last_junction_cdna: lastJunction ?? 0,
        status: "NMD_ESCAPE",
        consequence: "TRUNCATED_PROTEIN_EXPRESSED",
        rule_criterion: `start-proximal PTC (<${this.startProximalThreshold} nt from AUG); possible re-initiation`,
        confidence: 0.6,
        rationale:
          `PTC at cDNA pos ${ptcCdnaPos} lies ${distanceFromStart} nt downstream of the start codon. ` +
          `Start-proximal PTCs can evade NMD when ribosomes re-initiate at a downstream AUG, ` +
          `potentially producing an N-terminally truncated protein. Confirm with RT-qPCR and western blot.`,
      };
    }

    // Check if PTC is in the terminal exon
    const lastExon = transcript.exons[transcript.exons.length - 1];
    const isInLastExon = ptcCdnaPos >= lastExon.cdna_start;

    if (isInLastExon) {
      return {
        shift,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_junction: distanceToLastJunction,
        last_junction_cdna: lastJunction ?? 0,
        status: "NMD_ESCAPE",
        consequence: "TRUNCATED_PROTEIN_EXPRESSED",
        rule_criterion: "PTC located in terminal exon (downstream of all exon junctions)",
        confidence: 0.99,
        rationale:
          `PTC at cDNA pos ${ptcCdnaPos} falls in terminal exon ${lastExon.exon_number}. ` +
          `No downstream Exon Junction Complexes (EJCs) exist to recruit UPF1/SMG1. ` +
          `Transcript escapes NMD; truncated protein will be stably translated.`,
      };
    }

    // PTC is upstream of the last exon-exon junction
    if (distanceToLastJunction > this.triggerThreshold) {
      return {
        shift,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_junction: distanceToLastJunction,
        last_junction_cdna: lastJunction ?? 0,
        status: "NMD_TRIGGERED",
        consequence: "MESSENGER_RNA_DEGRADATION",
        rule_criterion: `PTC is ${distanceToLastJunction} nt upstream of last junction (> ${this.triggerThreshold} nt)`,
        confidence: 0.98,
        rationale:
          `PTC at cDNA pos ${ptcCdnaPos} is located ${distanceToLastJunction} nt upstream of the 3'-most ` +
          `exon-exon junction (cDNA pos ${lastJunction}), well exceeding the 50-55 nt threshold. ` +
          `Downstream EJCs remain bound, triggering SMG1/UPF1/UPF2 surveillance and rapid mRNA decay. ` +
          `Predicts complete functional knockout with zero or near-zero protein expression.`,
      };
    }

    if (distanceToLastJunction < 0) {
      return {
        shift,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_junction: distanceToLastJunction,
        last_junction_cdna: lastJunction ?? 0,
        status: "NMD_ESCAPE",
        consequence: "TRUNCATED_PROTEIN_EXPRESSED",
        rule_criterion: "PTC located downstream of last exon junction",
        confidence: 0.99,
        rationale: `PTC at cDNA pos ${ptcCdnaPos} is located downstream of the last exon-exon junction. No downstream EJCs exist to trigger NMD.`,
      };
    }

    if (distanceToLastJunction <= this.escapeThreshold) {
      return {
        shift,
        ptc_cdna_pos: ptcCdnaPos,
        distance_to_junction: distanceToLastJunction,
        last_junction_cdna: lastJunction ?? 0,
        status: "NMD_ESCAPE",
        consequence: "TRUNCATED_PROTEIN_EXPRESSED",
        rule_criterion: `PTC is ${distanceToLastJunction} nt upstream of last junction (<= ${this.escapeThreshold} nt)`,
        confidence: 0.95,
        rationale:
          `PTC at cDNA pos ${ptcCdnaPos} is within ${distanceToLastJunction} nt of the 3'-most junction ` +
          `(<= ${this.escapeThreshold} nt safety window). The terminating ribosome physically dislodges the ` +
          `remaining downstream EJC, permitting NMD escape and production of a truncated polypeptide.`,
      };
    }

    // Boundary transition zone: between escapeThreshold and triggerThreshold (e.g. 51-55 nt)
    return {
      shift,
      ptc_cdna_pos: ptcCdnaPos,
      distance_to_junction: distanceToLastJunction,
      last_junction_cdna: lastJunction ?? 0,
      status: "NMD_TRIGGERED",
      consequence: "MESSENGER_RNA_DEGRADATION",
      rule_criterion: `PTC is ${distanceToLastJunction} nt upstream of last junction (50-55 nt transition boundary)`,
      confidence: 0.85,
      rationale:
        `PTC at cDNA pos ${ptcCdnaPos} is ${distanceToLastJunction} nt upstream of the last junction ` +
        `within the 50-55 nt transition boundary zone. Predominant fate is NMD-mediated mRNA degradation, ` +
        `though minor hypomorphic escape cannot be completely ruled out without qPCR validation.`,
    };
  }

  /**
   * High-level helper mapping status and consequence strings.
   */
  /**
   * The fate of the premature-stop alleles, and how much of the sample they are.
   *
   * The ratios are taken within the alleles that carry a premature stop, so a single
   * allele gives 100 percent however rare it is. `sampleTotal`, the summed frequency of
   * every allele in the sample, is what keeps a byproduct of a fraction of a percent from
   * being reported with the confidence of a finding.
   */
  public static summarizeNmdCall(predictions: { prediction: NmdPrediction, efficiency: number }[], sampleTotal?: number): {
    dominantStatus: NmdStatus;
    dominantConsequence: NmdConsequence;
    certainty: "VERY_HIGH" | "HIGH" | "MODERATE" | "LOW" | "NONE";
    mechanism: string;
  } {
    if (predictions.length === 0) {
      return {
        dominantStatus: "NO_PTC_IN_FRAME",
        dominantConsequence: "IN_FRAME_ALTERED_PROTEIN",
        certainty: "NONE",
        mechanism: "No frameshift indels or premature termination codons detected.",
      };
    }

    let triggeredEff = 0.0;
    let escapeEff = 0.0;
    let totalEff = 0.0;

    for (const { prediction, efficiency } of predictions) {
      if (prediction.status === "NMD_TRIGGERED") triggeredEff += efficiency;
      else if (prediction.status === "NMD_ESCAPE") escapeEff += efficiency;
      totalEff += efficiency;
    }
    
    if (totalEff === 0.0) {
      return {
        dominantStatus: "NO_PTC_IN_FRAME",
        dominantConsequence: "IN_FRAME_ALTERED_PROTEIN",
        certainty: "NONE",
        mechanism: "Premature stop codon alleles carry no measurable allele frequency.",
      };
    }

    const triggeredRatio = triggeredEff / totalEff;
    const escapeRatio = escapeEff / totalEff;

    const dominantStatus = triggeredRatio >= escapeRatio ? "NMD_TRIGGERED" : "NMD_ESCAPE";
    const dominantRatio = Math.max(triggeredRatio, escapeRatio);
    
    let certainty: "VERY_HIGH" | "HIGH" | "MODERATE" | "LOW" | "NONE" = "MODERATE";
    if (dominantRatio >= 0.95) certainty = "VERY_HIGH";
    else if (dominantRatio >= 0.8) certainty = "HIGH";

    // What share of the whole sample carries a premature stop at all
    const shareOfSample = sampleTotal && sampleTotal > 0 ? totalEff / sampleTotal : null;
    let minorityNote = "";
    if (shareOfSample !== null && shareOfSample < 0.10) {
      certainty = "LOW";
      minorityNote =
        ` These alleles are ${(shareOfSample * 100).toFixed(1)}% of the sample, so this describes a minor byproduct rather than the outcome of the edit.`;
    } else if (shareOfSample !== null && shareOfSample < 0.35 && certainty !== "MODERATE") {
      certainty = "MODERATE";
      minorityNote = ` These alleles are ${(shareOfSample * 100).toFixed(0)}% of the sample.`;
    }
    const ofAlleles = shareOfSample !== null ? "premature-stop alleles" : "mutated alleles";

    if (dominantStatus === "NMD_TRIGGERED") {
      return {
        dominantStatus: "NMD_TRIGGERED",
        dominantConsequence: "MESSENGER_RNA_DEGRADATION",
        certainty,
        mechanism: `NMD is triggered for ${(triggeredRatio*100).toFixed(0)}% of ${ofAlleles}, leading to mRNA degradation.${minorityNote}`,
      };
    } else {
      return {
        dominantStatus: "NMD_ESCAPE",
        dominantConsequence: "TRUNCATED_PROTEIN_EXPRESSED",
        certainty,
        mechanism: `NMD escape occurs for ${(escapeRatio*100).toFixed(0)}% of ${ofAlleles}, producing truncated protein.${minorityNote}`,
      };
    }
  }
}
