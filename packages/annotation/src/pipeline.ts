import { findGuideCutInCdna } from "./consequences.js";
/**
 * Annotation pipeline
 *
 * Implements the core reasoning engine integrating:
 * 1. Quality gate (`passes_gate`): a read that fails it gets no assessment.
 * 2. Ensembl transcript & exon retrieval.
 * 3. UniProt domain and functional topology mapping.
 * 4. Codon translation & Open Reading Frame (ORF) shift tracking.
 * 5. 50-55 nt rule Nonsense-Mediated Decay (NMD) prediction.
 * 6. Protein domain disruption assessment.
 * 7. Actionable wet-lab troubleshooting prescriptions & structured report generation.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { EnsemblClient } from "./ensembl.js";
import { NmdPredictor } from "./nmd.js";
import { OrfTracker } from "./orf.js";
import {
  BiologicalAssessmentReport,
  GateRejectionReport,
  IndelTranslationOutcome,
  AnnotationInput,
  AnnotationOutput,
  TranscriptStructure,
  UniProtDomainAnnotation,
  WetLabPrescription,
} from "./types.js";
import { UniProtClient } from "./uniprot.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ReasoningEngineOptions {
  ensemblClient?: EnsemblClient;
  uniprotClient?: UniProtClient;
  orfTracker?: OrfTracker;
  forceOffline?: boolean;
}

export class ReasoningEngine {
  private readonly ensemblClient: EnsemblClient;
  private readonly uniprotClient: UniProtClient;
  private readonly orfTracker: OrfTracker;

  constructor(options: ReasoningEngineOptions = {}) {
    const forceOffline = options.forceOffline ?? false;
    this.ensemblClient = options.ensemblClient ?? new EnsemblClient({ forceOffline });
    this.uniprotClient = options.uniprotClient ?? new UniProtClient({ forceOffline });
    this.orfTracker = options.orfTracker ?? new OrfTracker();
  }

  /**
   * Primary entry point: Evaluates a trace's biological consequences.
   * Strictly enforces the quality gate.
   */
  public async evaluateTrace(payload: AnnotationInput): Promise<AnnotationOutput> {
    const { metric_state, qc_decision } = payload;

    // 1. Quality gate
    if (!qc_decision.passes_gate) {
      return this.generateGateRejectionReport(payload);
    }

    // 2. Resolve Genomic & Protein Models
    if (!payload.transcript_id) throw new Error("Missing required field: transcript_id");
    if (!payload.uniprot_accession) throw new Error("Missing required field: uniprot_accession");
    if (payload.cut_site_cdna === undefined && !payload.guide_rna) throw new Error("Must provide either cut_site_cdna or guide_rna");

    const transcriptId = payload.transcript_id;
    const uniprotAccession = payload.uniprot_accession;

    const transcript: TranscriptStructure = await this.ensemblClient.getTranscriptStructure(transcriptId);
    const uniprot: UniProtDomainAnnotation = await this.uniprotClient.getProteinDomains(uniprotAccession);
    
    const geneSymbol = payload.gene_symbol ?? transcript.gene_symbol ?? transcriptId;

    // 3. Determine Cleavage Cut Site in cDNA
    const cutSiteCdna = payload.cut_site_cdna ?? this.inferCutSiteCdna(transcript, payload.guide_rna!);

    // 4. Codon Translation & ORF Shift Tracking
    const alleles: IndelTranslationOutcome[] = this.orfTracker.translateIndelMixture(
      transcript,
      cutSiteCdna,
      metric_state.predicted_indel_efficiencies
    );

    // The allele a donor or pegRNA wrote has no length change to be found under, so it is
    // translated from the bases it changes and takes its place among the rest.
    if (payload.templated_allele && payload.templated_allele.efficiency > 0) {
      const { edits, efficiency, label, shares_the_unedited_allele } = payload.templated_allele;
      if (edits.length > 0) {
        try {
          alleles.push(this.orfTracker.trackTemplatedAllele(transcript, cutSiteCdna, edits, efficiency, label));
          if (shares_the_unedited_allele) {
            // These molecules were counted as unedited by the indel fit, which cannot see a
            // change that alters no length. Take them back out of it.
            const unedited = alleles.find((a) => a.kind === "wild_type");
            if (unedited) unedited.efficiency = Math.max(0, unedited.efficiency - efficiency);
          }
          alleles.sort((a, b) => b.efficiency - a.efficiency);
        } catch {
          // An edit that cannot be placed on the transcript is left out rather than
          // reported wrongly; the indel alleles still stand.
        }
      }
    }

    // 5. Aggregate Efficiencies & Genotype Stats
    const isWildType = (a: IndelTranslationOutcome) => (a.kind ? a.kind === "wild_type" : a.shift === 0);
    const totalEditing = alleles.reduce((sum, a) => (isWildType(a) ? sum : sum + a.efficiency), 0);
    const frameshiftEff = alleles.reduce((sum, a) => (a.is_frameshift ? sum + a.efficiency : sum), 0);
    const inFrameEff = alleles.reduce(
      (sum, a) => (!isWildType(a) && !a.is_frameshift ? sum + a.efficiency : sum),
      0
    );
    const wtEff = alleles.find(isWildType)?.efficiency ?? 0;
    // The most common *edited* allele, which is what the reader is asking about. Taking the
    // most common allele of any kind named the unedited one whenever editing was partial.
    const dominantAllele = alleles.filter((a) => !isWildType(a))[0]?.shift_str ?? "0";

    // 6. NMD fate across every allele carrying a premature stop. A nonsense base edit makes
    // one without a frameshift, which is the point of a cytosine knockout, so looking only
    // at frameshifts would miss the edit the run was for.
    const ptcAlleles = alleles.filter((a) => a.ptc_detected);
    const nmdPredictions = ptcAlleles.map((a) => ({
      prediction: {
        shift: a.shift,
        ptc_cdna_pos: a.ptc_cdna_pos!,
        distance_to_junction: a.distance_to_last_exon_junction!,
        last_junction_cdna: transcript.last_exon_junction_cdna ?? 0,
        status: a.nmd_status as "NMD_TRIGGERED" | "NMD_ESCAPE",
        consequence: a.nmd_consequence as "MESSENGER_RNA_DEGRADATION" | "TRUNCATED_PROTEIN_EXPRESSED",
        rule_criterion: `${a.distance_to_last_exon_junction} nt upstream of last junction`,
        confidence: 0.98,
        rationale: a.molecular_mechanism,
      },
      efficiency: a.efficiency
    }));

    const sampleTotal = alleles.reduce((sum, a) => sum + a.efficiency, 0);
    const nmdSummary = NmdPredictor.summarizeNmdCall(nmdPredictions, sampleTotal);

    // 7. UniProt Domain Disruption Mapping, against the most common truncating allele
    const dominantPtc = [...ptcAlleles].sort((a, b) => b.efficiency - a.efficiency)[0] ?? null;
    const cutResidueIndex = alleles.length > 0 ? alleles[0].cut_residue_index : 144;
    const ptcResidueIndex = dominantPtc?.ptc_residue_index ?? null;

    const domainDisruption = this.uniprotClient.assessDomainDisruption(
      uniprot,
      cutResidueIndex,
      ptcResidueIndex
    );

    // 8. Wet-Lab Prescriptions & Orthogonal Assays
    const prescription = this.formulateWetLabPrescription(
      geneSymbol,
      qc_decision.clone_action,
      qc_decision.genotype_classification,
      nmdSummary.dominantStatus,
      frameshiftEff,
      uniprot.sequence?.length ?? 500
    );

    // 9. Synthesize Publication-Grade Markdown Report
    const markdownReport = this.generateMarkdownReport({
      sample_id: metric_state.sample_id,
      gene_symbol: geneSymbol,
      transcript_id: transcript.transcript_id,
      uniprot_accession: uniprot.accession,
      qc_decision,
      metric_state,
      transcript,
      cutSiteCdna,
      alleles,
      totalEditing,
      frameshiftEff,
      inFrameEff,
      wtEff,
      dominantAllele,
      nmdSummary,
      domainDisruption,
      prescription,
    });

    const report: BiologicalAssessmentReport = {
      gated: false,
      sample_id: metric_state.sample_id,
      gene_symbol: geneSymbol,
      transcript_id: transcript.transcript_id,
      uniprot_accession: uniprot.accession,
      qc_evaluation: {
        can_proceed: qc_decision.passes_gate,
        qc_status: qc_decision.qc_status,
        failure_mode: qc_decision.failure_mode,
        confidence_score: qc_decision.confidence_score,
        deconvolution_r_squared: metric_state.deconvolution_r_squared,
      },
      genotype_call: qc_decision.genotype_classification,
      editing_summary: {
        total_editing_efficiency: Number(totalEditing.toFixed(4)),
        frameshift_efficiency: Number(frameshiftEff.toFixed(4)),
        in_frame_efficiency: Number(inFrameEff.toFixed(4)),
        wildtype_efficiency: Number(wtEff.toFixed(4)),
        dominant_indel: dominantAllele,
      },
      alleles,
      nmd_overall_call: {
        dominant_nmd_status: nmdSummary.dominantStatus,
        dominant_consequence: nmdSummary.dominantConsequence,
        functional_knockout_certainty: nmdSummary.certainty,
        nmd_mechanism: nmdSummary.mechanism,
      },
      domain_disruption: domainDisruption,
      wet_lab_prescription: prescription,
      markdown_report: markdownReport,
      timestamp: new Date().toISOString(),
    };

    return report;
  }

  /**
   * Generates a hard-rejection report when the quality gate disallows the annotation pipeline.
   */
  public generateGateRejectionReport(payload: AnnotationInput): GateRejectionReport {
    const { metric_state, qc_decision } = payload;
    const reasonsList = qc_decision.reasons?.length ? qc_decision.reasons : [
      `Trace quality failed the quality gate with QC status ${qc_decision.qc_status}`,
      `Deconvolution R² (${(metric_state.deconvolution_r_squared !== null ? metric_state.deconvolution_r_squared.toFixed(3) : "n/a")}) below diagnostic threshold (0.85)`,
    ];

    let recommendation = "Re-sequence trace with higher template concentration or primer redesign.";
    if (qc_decision.failure_mode === "POLYCLONAL_CONTAMINATION") {
      recommendation = "Serial dilute culture well to isolate single-cell monoclonal colonies before re-sequencing.";
    } else if (qc_decision.failure_mode === "LOW_TEMPLATE_CONCENTRATION") {
      recommendation = "Re-extract genomic DNA and increase PCR template input to >= 20 ng/uL.";
    } else if (qc_decision.failure_mode === "PRIMER_DIMER_SLIPPAGE") {
      recommendation = "Perform 1.5% agarose gel purification to remove primer-dimer artifacts prior to cycle sequencing.";
    }

    return {
      gated: true,
      sample_id: metric_state.sample_id,
      reason:
        `the quality gate rejected this read: ${qc_decision.qc_status} ` +
        `(${qc_decision.failure_mode}). Deconvolution R² was ${(metric_state.deconvolution_r_squared !== null ? metric_state.deconvolution_r_squared.toFixed(3) : "n/a")}. ` +
        `No assessment was written for it.`,
      qc_status: qc_decision.qc_status,
      failure_mode: qc_decision.failure_mode,
      confidence_score: qc_decision.confidence_score,
      reasons: reasonsList,
      recommendation,
    };
  }

  /**
   * System and user prompts for the narrative assessment of a read that passed the gate.
   *
   * The model only sees what the deterministic pipeline computed (`report`), so its
   * text can be checked against that payload afterwards (see the rule engine's grounding verifier).
   */
  public buildLlmPrompt(
    report: BiologicalAssessmentReport,
    extraFacts: Record<string, unknown> = {}
  ): { system: string; user: string; facts: Record<string, unknown> } {
    const read = (name: string, fallback: string) => {
      const p = path.resolve(__dirname, "../prompts", name);
      return fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : fallback;
    };
    const facts = { ...llmFacts(report), ...extraFacts };
    const user = read("biological_triage_user.md", "<assessment>\n{{ASSESSMENT_JSON}}\n</assessment>")
      .replace(/{{SAMPLE_ID}}/g, report.sample_id)
      .replace(/{{GENE_SYMBOL}}/g, report.gene_symbol)
      .replace(/{{TRANSCRIPT_ID}}/g, report.transcript_id)
      .replace(/{{UNIPROT_ACCESSION}}/g, report.uniprot_accession)
      .replace(/{{ASSESSMENT_JSON}}/g, () => JSON.stringify(facts, null, 2));
    return {
      system: read("biological_triage_system.md", "You are an expert in genome editing reviewing a Sanger result."),
      user,
      facts,
    };
  }

  /**
   * Locates the SpCas9 cut site for a guide in the transcript cDNA (either strand, NGG PAM required).
   * Returns the 1-indexed cDNA position of the first nucleotide 3' of the blunt cut.
   */
  private inferCutSiteCdna(transcript: TranscriptStructure, guideRna: string): number {
    return findGuideCutInCdna(transcript, guideRna);
  }

  private formulateWetLabPrescription(
    geneSymbol: string,
    cloneAction: string,
    genotype: string,
    nmdStatus: string,
    frameshiftEff: number,
    proteinLength: number
  ): WetLabPrescription {
    const kda = (proteinLength * 0.11).toFixed(1);
    const massStr = `~${kda} kDa (predicted unglycosylated mass)`;

    if (cloneAction === "NOT_APPLICABLE") {
      return {
        clone_action: "NOT_APPLICABLE",
        recommended_actions: [],
        phenotype_prediction: `Pool of edited cells: ${(frameshiftEff * 100).toFixed(1)}% of ${geneSymbol} alleles carry a frameshift, so the pool mixes knockout, partially edited and unedited cells.`,
        assay_recommendations: [
          `Amplicon Deep Sequencing: Quantify the pool's indel distribution down to 0.1% frequency.`,
          `Western Blot: Probe pool lysate with anti-${geneSymbol} antibody (expect reduction, not loss, of the ${massStr} band).`,
        ],
        western_blot_prediction: `Reduced ${massStr} band, in proportion to the cells with every copy knocked out.`,
        flow_cytometry_prediction: `A ${geneSymbol}-negative subpopulation beside ${geneSymbol}-positive cells.`,
      };
    }

    if (cloneAction === "PICK_AND_EXPAND") {
      if (nmdStatus === "NMD_TRIGGERED") {
        return {
          clone_action: "PICK_AND_EXPAND",
          recommended_actions: [
            `Expand culture well to 6-well plate and prepare cryopreserved backup stock (2x 10^6 cells/vial).`,
            `Harvest cell pellet for genomic DNA extraction to archive clonal sequence.`,
            `Proceed with functional phenotypic assays (e.g. ligand uptake, signaling stimulation).`,
          ],
          phenotype_prediction: `Genotype: ${genotype}. Complete functional null knockout of ${geneSymbol}. Biallelic frameshift indels trigger total mRNA degradation via NMD.`,
          assay_recommendations: [
            `RT-qPCR: Measure ${geneSymbol} transcript abundance relative to GAPDH/ACTB using exon-spanning primers (expect > 85% mRNA loss).`,
            `Western Blot: Probe whole cell lysate with C-terminal anti-${geneSymbol} antibody (expect complete absence of canonical ${massStr} band).`,
            `Flow Cytometry: Stain intact live cells with fluorochrome-conjugated anti-${geneSymbol} to confirm 100% loss of cell-surface antigen display.`,
          ],
          western_blot_prediction: `Complete loss of canonical ${massStr} band. No truncated bands expected due to rapid NMD degradation.`,
          flow_cytometry_prediction: `Mean Fluorescence Intensity (MFI) shifts entirely to isotype control level (100% ${geneSymbol}-negative population).`,
        };
      } else if (nmdStatus === "NMD_ESCAPE") {
        return {
          clone_action: "PICK_AND_EXPAND",
          recommended_actions: [
            `Expand culture well to 6-well plate and prepare cryopreserved backup stock (2x 10^6 cells/vial).`,
            `Harvest cell pellet for genomic DNA extraction to archive clonal sequence.`,
            `Proceed with functional phenotypic assays, but be aware that loss of function is not guaranteed (possible dominant-negative or hypomorphic effect).`,
          ],
          phenotype_prediction: `Genotype: ${genotype}. Knockout uncertain for ${geneSymbol}. mRNA escapes NMD and may produce a truncated protein.`,
          assay_recommendations: [
            `Western Blot: Probe whole cell lysate with N-terminal anti-${geneSymbol} antibody to detect the potential truncated product.`,
          ],
          western_blot_prediction: `Potential truncated protein band smaller than ${massStr}.`,
          flow_cytometry_prediction: `Variable. Extracellular domains might still be expressed and detectable on the cell surface depending on truncation site.`,
        };
      } else {
        // NO_PTC_IN_FRAME
        return {
          clone_action: "PICK_AND_EXPAND",
          recommended_actions: [
            `Expand culture well to 6-well plate and prepare cryopreserved backup stock (2x 10^6 cells/vial).`,
            `Harvest cell pellet for genomic DNA extraction to archive clonal sequence.`,
            `Proceed with functional phenotypic assays to assess in-frame alteration.`,
          ],
          phenotype_prediction: `Genotype: ${genotype}. In-frame edit of ${geneSymbol} produces an altered full-length protein.`,
          assay_recommendations: [
            `Western Blot: Probe whole cell lysate with anti-${geneSymbol} antibody.`,
          ],
          western_blot_prediction: `Altered full-length protein expression near ${massStr}.`,
          flow_cytometry_prediction: `Likely normal cell-surface antigen expression, though specific epitopes may be altered.`,
        };
      }
    }

    if (cloneAction === "RE_SEQUENCE") {
      return {
        clone_action: "RE_SEQUENCE",
        recommended_actions: [
          `Do not discard culture well; maintain in low-passage feeder conditions.`,
          `Perform genomic PCR using high-fidelity polymerase (Q5/Phusion) and re-sequence with reverse primer.`,
          `Alternatively, submit PCR amplicon for Next-Generation Sequencing (Illumina CRISPR Amplicon-Seq, >= 5,000 reads) to resolve low-frequency mosaic alleles.`,
        ],
        phenotype_prediction: `Ambiguous or mosaic editing. High editing efficiency detected (${(frameshiftEff * 100).toFixed(1)}%), but trace metrics warrant validation before expansion.`,
        assay_recommendations: [
          `PCR Gel Electrophoresis: Verify single clean ~500 bp amplicon without non-specific primer dimers.`,
          `Amplicon Deep Sequencing: Accurately quantify true indel distribution down to 0.1% frequency.`,
        ],
        western_blot_prediction: `Potential partial reduction in protein abundance depending on unedited WT fraction.`,
        flow_cytometry_prediction: `Heterogeneous population with both ${geneSymbol}-positive and ${geneSymbol}-negative subpopulations.`,
      };
    }

    // DISCARD
    return {
      clone_action: "DISCARD",
      recommended_actions: [
        `Terminate culture well to optimize incubator capacity and avoid expanding non-knockout lines.`,
        `Review transfection/electroporation protocol and guide RNA design if editing was absent.`,
      ],
      phenotype_prediction: `Wild-type or non-disruptive editing outcome. Fails functional knockout criteria.`,
      assay_recommendations: [
        `Re-evaluate sgRNA cutting efficiency in a transient pool before plating new single-cell clones.`,
      ],
      western_blot_prediction: `Normal full-length protein expression indistinguishable from unedited parental control.`,
      flow_cytometry_prediction: `Normal cell-surface antigen expression matching wild-type control.`,
    };
  }

  private generateMarkdownReport(ctx: {
    sample_id: string;
    gene_symbol: string;
    transcript_id: string;
    uniprot_accession: string;
    qc_decision: any;
    metric_state: any;
    transcript: TranscriptStructure;
    cutSiteCdna: number;
    alleles: IndelTranslationOutcome[];
    totalEditing: number;
    frameshiftEff: number;
    inFrameEff: number;
    wtEff: number;
    dominantAllele: string;
    nmdSummary: any;
    domainDisruption: any;
    prescription: WetLabPrescription;
  }): string {
    const {
      sample_id,
      gene_symbol,
      transcript_id,
      uniprot_accession,
      qc_decision,
      metric_state,
      transcript,
      cutSiteCdna,
      alleles,
      totalEditing,
      frameshiftEff,
      inFrameEff,
      wtEff,
      nmdSummary,
      domainDisruption,
      prescription,
    } = ctx;

    const cutExon = transcript.exons.find(e => cutSiteCdna >= e.cdna_start && cutSiteCdna <= e.cdna_end);
    const exonNumber = cutExon ? cutExon.exon_number : '?';

    const alleleRows = alleles
      .map(
        (a) =>
          `| ${a.shift_str.padEnd(6)} | ${(a.efficiency * 100).toFixed(1)}% | ` +
          // A substitution written by a donor, a pegRNA or a base editor shifts no frame, and
          // calling it "In-Frame" beside its own premature stop reads as a contradiction
          `${a.is_frameshift ? "Frameshift" : a.kind === "templated" ? "Substitution" : a.kind === "wild_type" ? "Unedited" : "In-Frame"} | ` +
          `${a.ptc_detected ? `AA ${a.ptc_residue_index} (cDNA ${a.ptc_cdna_pos})` : "None (Full Length)"} | ` +
          `${a.distance_to_last_exon_junction !== null ? `${a.distance_to_last_exon_junction} nt` : "N/A"} | ` +
          `${a.nmd_status} |`
      )
      .join("\n");

    const disruptedDomainsList =
      domainDisruption.disrupted_domains.map((d: any) => `- **${d.description || d.type}** (Residues ${d.start}-${d.end})`).join("\n") || "- None";

    const retainedDomainsList =
      domainDisruption.retained_domains.map((d: any) => `- **${d.description || d.type}** (Residues ${d.start}-${d.end})`).join("\n") || "- None";

    const lostMotifsList =
      domainDisruption.lost_motifs.map((m: any) => `- **${m.description || m.type}** (Residues ${m.start}-${m.end})`).join("\n") || "- None";

    const assayRecs = prescription.assay_recommendations.map((a) => `- ${a}`).join("\n");

    return `# TracePulse Biological Assessment Report: ${sample_id}

## 1. Executive Summary
- **Target Locus**: ${gene_symbol} (${transcript_id} / UniProt ${uniprot_accession})
- **Quality gate**: **${qc_decision.qc_status}** (Confidence: ${(qc_decision.confidence_score * 100).toFixed(1)}%, R² = ${(metric_state.deconvolution_r_squared !== null ? metric_state.deconvolution_r_squared.toFixed(3) : "n/a")})
- **Genotype Classification**: **${qc_decision.genotype_classification}**
- **Functional Knockout Certainty**: **${nmdSummary.certainty}** (${nmdSummary.dominantStatus})

---

## 2. Quantitative Editing & Molecular Genotype Breakdown
- **Total CRISPR Editing Efficiency**: ${(totalEditing * 100).toFixed(1)}%
- **Frameshift Indel Fraction**: ${(frameshiftEff * 100).toFixed(1)}%
- **In-Frame Edit Fraction**: ${(inFrameEff * 100).toFixed(1)}%
- **Residual Wild-Type Fraction**: ${(wtEff * 100).toFixed(1)}%
- **Cleavage Site**: cDNA position ${cutSiteCdna} (Exon ${exonNumber} of ${transcript.exons.length})

### Deconvolved Allele Table
| Indel  | Frequency | Type        | Premature Stop (PTC) | Dist to Last Junction | NMD Status |
|:-------|:----------|:------------|:---------------------|:----------------------|:-----------|
${alleleRows}

---

## 3. Biophysical Nonsense-Mediated Decay (NMD) Analysis
- **Dominant Consequence**: \`${nmdSummary.dominantConsequence}\`
- **Exon-Exon Junction Context**: 3'-most junction is located at cDNA position ${transcript.last_exon_junction_cdna}.
- **The 50-55 nt Rule Assessment**:
  ${nmdSummary.mechanism}

---

## 4. Protein Domain Architecture & Topological Impact
- **Cleavage Site in Protein**: Amino acid residue ${domainDisruption.cut_residue_index}
- **Transmembrane Domain**: \`${domainDisruption.transmembrane_status}\`
- **Cytoplasmic Signaling Tail**: \`${domainDisruption.cytoplasmic_tail_status}\`

### Disrupted or Lost Domains
${disruptedDomainsList}

### Abolished Regulatory & Signaling Motifs
${lostMotifsList}

### Retained Upstream Domains
${retainedDomainsList}

---

## 5. Orthogonal Validation

### Phenotype & Assay Predictions
- **Functional Phenotype**: ${prescription.phenotype_prediction}
- **Western Blot**: ${prescription.western_blot_prediction}
- **Flow Cytometry**: ${prescription.flow_cytometry_prediction}

### Suggested Orthogonal Bench Assays
${assayRecs}

*Report generated autonomously by TracePulse Biological Reasoning Engine.*
`;
  }
}

/** The parts of a report the model may cite: everything except long sequences and prose templates. */
export function llmFacts(report: BiologicalAssessmentReport): Record<string, unknown> {
  const feature = (f: { type?: string; description?: string; start?: number; end?: number }) => ({
    type: f.type, description: f.description, start: f.start, end: f.end,
  });
  const d = report.domain_disruption;
  return {
    sample_id: report.sample_id,
    gene_symbol: report.gene_symbol,
    transcript_id: report.transcript_id,
    uniprot_accession: report.uniprot_accession,
    qc: report.qc_evaluation,
    genotype_call: report.genotype_call,
    editing_summary: report.editing_summary,
    alleles: report.alleles.map((a) => ({
      shift: a.shift_str,
      // What wrote this allele: the donor or pegRNA, an indel at the cut, or nothing
      kind: a.kind ?? (a.shift === 0 ? "wild_type" : "indel"),
      frequency: a.efficiency,
      frameshift: a.is_frameshift,
      cut_residue: a.cut_residue_index,
      premature_stop_residue: a.ptc_residue_index,
      premature_stop_cdna: a.ptc_cdna_pos,
      nt_to_last_exon_junction: a.distance_to_last_exon_junction,
      nmd_status: a.nmd_status,
      consequence: a.nmd_consequence,
    })),
    nmd: report.nmd_overall_call,
    domains: {
      cut_residue: d.cut_residue_index,
      premature_stop_residue: d.ptc_residue_index,
      transmembrane: d.transmembrane_status,
      cytoplasmic_tail: d.cytoplasmic_tail_status,
      disrupted: d.disrupted_domains.map(feature),
      retained: d.retained_domains.map(feature),
      lost_motifs: d.lost_motifs.map(feature),
      lost_binding_sites: d.lost_binding_sites.map(feature),
    },
    recommendation: {
      assays: report.wet_lab_prescription.assay_recommendations,
    },
  };
}

