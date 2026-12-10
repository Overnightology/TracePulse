/**
 * Type definitions for annotation pipeline.
 *
 * Includes Ensembl transcript models, UniProt annotations,
 * codon translation, ORF tracking, 50-55 nt rule NMD prediction,
 * and the biological assessment report schema.
 */

import type {
  CloneAction,
  FailureMode,
  GenotypeClassification,
  QcStatus,
  SangerQcDecision,
  TraceMetricState,
} from "@tracepulse/rules";

export { CloneAction, FailureMode, GenotypeClassification, QcStatus, SangerQcDecision, TraceMetricState };

// ==========================================
// Ensembl Exon & Transcript Structure Types
// ==========================================

export interface Exon {
  exon_number: number;
  exon_id: string;
  cdna_start: number;
  cdna_end: number;
  length: number;
  genomic_offset_start?: number; // 0-based offset in TranscriptStructure.genomic_sequence (transcript orientation)
  genomic_offset_end?: number;   // exclusive
}

export interface TranscriptStructure {
  transcript_id: string;
  gene_id: string;
  gene_symbol: string | null;
  species: string;
  chromosome: string;
  strand: number;
  cdna_length: number;
  cds_start: number | null; // 1-based, relative to cDNA
  cds_end: number | null; // 1-based, relative to cDNA
  cds_length: number | null;
  protein_length: number | null;
  exons: Exon[];
  exon_junctions_cdna: number[];
  last_exon_junction_cdna: number | null;
  cdna_sequence?: string;
  genomic_sequence?: string;   // unspliced transcript span, transcript orientation
  genomic_start?: number;      // chromosome coordinates of that span (1-based, inclusive; GRCh38)
  genomic_end?: number;
  protein_sequence?: string;
  translation_id?: string;
  uniprot_accession?: string;
}

export interface ExonMappingResult {
  exon_number: number;
  exon_id: string;
  offset_in_exon: number; // 1-indexed position within exon
  is_first_exon: boolean;
  is_last_exon: boolean;
  distance_to_downstream_junction: number | null; // null if last exon
  distance_to_last_junction: number; // nt to 3'-most junction (negative if in last exon)
}

// ==========================================
// UniProt Domain & Feature Types
// ==========================================

export interface UniProtFeature {
  type: string;
  description: string;
  start: number; // 1-indexed amino acid
  end: number;   // 1-indexed amino acid
  featureId?: string;
}

export interface UniProtDomainAnnotation {
  accession: string;
  entryName: string;
  geneSymbol: string;
  proteinName: string;
  sequence: string;
  length: number;
  features: UniProtFeature[];
  domains: UniProtFeature[];
  topological_domains: UniProtFeature[];
  motifs: UniProtFeature[];
  binding_sites: UniProtFeature[];
  signal_peptide?: UniProtFeature;
  transmembrane_regions: UniProtFeature[];
}

export interface DomainDisruptionAssessment {
  cut_residue_index: number;
  ptc_residue_index: number | null;
  retained_domains: UniProtFeature[];
  disrupted_domains: UniProtFeature[];
  lost_motifs: UniProtFeature[];
  lost_binding_sites: UniProtFeature[];
  transmembrane_status: "RETAINED" | "DISRUPTED" | "COMPLETELY_LOST";
  cytoplasmic_tail_status: "RETAINED" | "DISRUPTED" | "COMPLETELY_LOST";
  summary: string;
}

// ==========================================
// Codon Translation & ORF Types
// ==========================================

export type NmdStatus = "NMD_TRIGGERED" | "NMD_ESCAPE" | "NO_PTC_IN_FRAME";
export type NmdConsequence =
  | "MESSENGER_RNA_DEGRADATION"
  | "TRUNCATED_PROTEIN_EXPRESSED"
  | "IN_FRAME_ALTERED_PROTEIN"
  | "FULL_LENGTH_WILD_TYPE";

export interface IndelTranslationOutcome {
  shift: number;
  shift_str: string;
  /**
   * What kind of allele this is. A templated allele comes from a donor or a pegRNA and
   * usually changes bases without changing length, so it cannot be told apart from the
   * unedited allele by shift alone. Absent on records written before this existed, where
   * shift 0 means unedited.
   */
  kind?: "wild_type" | "indel" | "templated";
  efficiency: number;
  is_frameshift: boolean;
  cut_residue_index: number;
  mutant_protein_sequence: string;
  ptc_detected: boolean;
  ptc_residue_index: number | null;
  ptc_cdna_pos: number | null;
  distance_to_last_exon_junction: number | null;
  nmd_status: NmdStatus;
  nmd_consequence: NmdConsequence;
  molecular_mechanism: string;
}

export interface NmdPrediction {
  shift: number;
  ptc_cdna_pos: number;
  distance_to_junction: number;
  last_junction_cdna: number;
  status: "NMD_TRIGGERED" | "NMD_ESCAPE";
  consequence: "MESSENGER_RNA_DEGRADATION" | "TRUNCATED_PROTEIN_EXPRESSED";
  rule_criterion: string;
  confidence: number;
  rationale: string;
}

// ==========================================
// Biological Reasoning Reports
// ==========================================

export interface GateRejectionReport {
  gated: true;
  sample_id: string;
  reason: string;
  qc_status: QcStatus;
  failure_mode: FailureMode;
  confidence_score: number;
  reasons: string[];
  recommendation: string;
}

export interface WetLabPrescription {
  clone_action: CloneAction;
  recommended_actions: string[];
  phenotype_prediction: string;
  assay_recommendations: string[];
  western_blot_prediction: string;
  flow_cytometry_prediction: string;
}

export interface BiologicalAssessmentReport {
  gated: false;
  sample_id: string;
  gene_symbol: string;
  transcript_id: string;
  uniprot_accession: string;
  qc_evaluation: {
    can_proceed: boolean;
    qc_status: QcStatus;
    failure_mode: FailureMode;
    confidence_score: number;
    deconvolution_r_squared: number | null;
  };
  genotype_call: GenotypeClassification;
  editing_summary: {
    total_editing_efficiency: number;
    frameshift_efficiency: number;
    in_frame_efficiency: number;
    wildtype_efficiency: number;
    dominant_indel: string;
  };
  alleles: IndelTranslationOutcome[];
  nmd_overall_call: {
    dominant_nmd_status: NmdStatus;
    dominant_consequence: NmdConsequence;
    functional_knockout_certainty: "VERY_HIGH" | "HIGH" | "MODERATE" | "LOW" | "NONE";
    nmd_mechanism: string;
  };
  domain_disruption: DomainDisruptionAssessment;
  wet_lab_prescription: WetLabPrescription;
  markdown_report: string;
  timestamp: string;
}

export type AnnotationOutput = BiologicalAssessmentReport | GateRejectionReport;

export interface AnnotationInput {
  metric_state: TraceMetricState;
  qc_decision: SangerQcDecision;
  gene_symbol?: string;
  transcript_id: string;
  uniprot_accession: string;
  cut_site_cdna?: number;
  guide_rna?: string;
  /**
   * The allele a donor or pegRNA wrote, when there is one. Without it the protein-level
   * report is drawn from the indel mixture alone, and in a knock-in or prime editing run
   * the intended edit is the one allele missing from it.
   */
  templated_allele?: {
    edits: { cdna_pos: number; ref: string; alt: string }[];
    efficiency: number;
    label: string;
    /**
     * Set when the indel fit counted these molecules among the unedited ones, which is the
     * case for a base editor: it changes no length, so the fit cannot see it and its
     * molecules land on shift 0. The unedited allele is reduced by this allele's frequency
     * so the two are not added together. A donor or pegRNA run leaves it unset, since its
     * own decomposition already separates the edit from the unedited allele.
     */
    shares_the_unedited_allele?: boolean;
  };
}
