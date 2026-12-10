/**
 * Rule engine schema definitions for Sanger Quality Control & CRISPR Genotype Triage.
 *
 * Conforms to the TracePulse architecture the quality gate rubric.
 */

export type EditingMode = "KNOCKOUT" | "BASE_EDITING" | "HDR" | "PRIME_EDITING";

export interface TraceMetricState {
  sample_id: string;
  mean_phred_score: number;
  min_phred_in_window: number;
  signal_to_noise_ratio: number;
  peak_spacing_stdev: number;
  uncalled_secondary_peaks_ratio: number;
  deconvolution_r_squared: number | null;
  predicted_indel_efficiencies: Record<string, number>;
  /** Editing strategy of the experiment; absent means KNOCKOUT. */
  editing_mode?: EditingMode;
  /** Base editing: max conversion inside the editing window (0..1). */
  base_edit_target_conversion?: number | null;
  /** Base editing: max bystander conversion outside the editing window. */
  base_edit_bystander_max?: number | null;
  /** HDR: fraction of alleles matching the intended donor sequence. */
  hdr_efficiency?: number | null;
  /** Prime editing: fraction of alleles carrying the pegRNA-encoded edit. */
  prime_edit_efficiency?: number | null;
}

export const SangerQcRubric = {
  qc_status: {
    type: "choice",
    options: ["PASS", "WARN_MARGINAL_QUALITY", "FAIL_UNREADABLE"],
    question: "Based on SNR, Phred scores, and deconvolution R², does this trace meet diagnostic standards?"
  },
  failure_mode: {
    type: "choice",
    options: [
      "NONE",
      "EARLY_DYE_BLOB",
      "SECONDARY_STRUCTURE_HAIRPIN",
      "POLYCLONAL_CONTAMINATION",
      "PRIMER_DIMER_SLIPPAGE",
      "LOW_TEMPLATE_CONCENTRATION"
    ],
    question: "If quality is degraded or deconvolution failed, what is the primary physical wet-lab failure mode?"
  },
  genotype_classification: {
    type: "choice",
    options: [
      "BIALLELIC_FRAME_SHIFT_KO",
      "HETEROZYGOUS_KO_WT",
      "IN_FRAME_EDIT_ONLY",
      "UNEDITED_WILD_TYPE",
      "POLYCLONAL_MOSAIC",
      "BASE_EDITED_HOMOZYGOUS",
      "BASE_EDITED_HETEROZYGOUS",
      "HDR_HOMOZYGOUS",
      "HDR_HETEROZYGOUS",
      "HDR_WITH_INDEL",
      "PRIME_EDITED_HOMOZYGOUS",
      "PRIME_EDITED_HETEROZYGOUS",
      "PRIME_EDITED_WITH_INDEL",
      "NON_CODING_EDIT_ALL_COPIES",
      "NON_CODING_EDIT_WITH_WT",
      "EDITED_POOL",
      "NOT_CALLED"
    ],
    question: "What is the genetic editing outcome indicated by the decomposition matrix?"
  },
  clone_action: {
    type: "choice",
    options: ["PICK_AND_EXPAND", "RE_SEQUENCE", "DISCARD", "NOT_APPLICABLE"],
    question: "What direct operational action should the lab technician take on this culture well?"
  }
} as const;

export type QcStatus = (typeof SangerQcRubric.qc_status.options)[number];

export type FailureMode = (typeof SangerQcRubric.failure_mode.options)[number];

export type GenotypeClassification = (typeof SangerQcRubric.genotype_classification.options)[number];

export type CloneAction = (typeof SangerQcRubric.clone_action.options)[number];

export interface MetricsSummary {
  mean_phred_score: number;
  min_phred_in_window: number;
  signal_to_noise_ratio: number;
  peak_spacing_stdev: number;
  uncalled_secondary_peaks_ratio: number;
  deconvolution_r_squared: number | null;
  total_indel_efficiency: number;
  frameshift_efficiency: number;
  in_frame_efficiency: number;
  wt_efficiency: number;
}

/** One trace metric against the thresholds the rule engine's read-quality rule applies to it. */
export interface QcMetricCheck {
  key: "mean_phred_score" | "min_phred_in_window" | "signal_to_noise_ratio" | "peak_spacing_stdev" | "uncalled_secondary_peaks_ratio" | "deconvolution_r_squared";
  value: number | null;
  direction: "min" | "max";   // "min": value must reach the thresholds; "max": must stay under them
  warn: number;
  fail: number | null;        // null: this metric can only warn
  status: "pass" | "warn" | "fail" | "not_applicable";
}

export interface SangerQcDecision {
  sample_id: string;
  qc_status: QcStatus;
  failure_mode: FailureMode;
  genotype_classification: GenotypeClassification;
  clone_action: CloneAction;
  confidence_score: number; // P in [0.0, 1.0]
  passes_gate: boolean; // P >= 0.85
  reasons: string[];
  metrics_summary: MetricsSummary;
  metric_checks: QcMetricCheck[];
  timestamp: string;
}
