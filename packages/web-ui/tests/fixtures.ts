import type { AnalysisRecord, RecordSample } from "../src/api/types";

export const koSample = {
  sample_id: "s1",
  file_name: "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1",
  error: null,
  metric_state: {
    sample_id: "s1", mean_phred_score: 39.41, min_phred_in_window: 26.75, signal_to_noise_ratio: 22.21,
    peak_spacing_stdev: 1.62, uncalled_secondary_peaks_ratio: 0.064, deconvolution_r_squared: 0.9016,
    predicted_indel_efficiencies: { "-1": 0.2059, "+1": 0.193, "-4": 0.138, "0": 0.0317 },
    editing_mode: "KNOCKOUT", base_edit_target_conversion: null, base_edit_bystander_max: null, hdr_efficiency: null,
  },
  alignment: { seq_offset: 2, cut_index_edited: 116, cut_index_reference: 114, window_start: 120, window_end: 180, qc_region_start: 18, qc_region_end: 105 },
  indel_distribution: { "-1": 0.2059, "+1": 0.193, "-4": 0.138, "0": 0.0317 },
  knockout_score: 0.8013,
  alleles: [
    { aligned_sequence: "CCCAAAATCCTCATCCCTGG-ACTCTAGAACCCGGCCACT", reference_sequence: "CCCAAAATCCTCATCCCTGGCACTCTAGAACCCGGCCACT", frequency: 0.2059, n_deleted: 1, n_inserted: 0, n_mutated: 0, category: "INDEL", label: "-1", window_start: 94 },
    { aligned_sequence: "CCCAAAATCCTCATCCCTGGGCACTCTAGAACCCGGCCACT", reference_sequence: "CCCAAAATCCTCATCCCTGG-CACTCTAGAACCCGGCCACT", frequency: 0.193, n_deleted: 0, n_inserted: 1, n_mutated: 0, category: "INDEL", label: "+1", window_start: 94 },
    { aligned_sequence: "CCCAAAATCCTCATCCCTGGCACTCTAGAACCCGGCCACT", reference_sequence: "CCCAAAATCCTCATCCCTGGCACTCTAGAACCCGGCCACT", frequency: 0.0317, n_deleted: 0, n_inserted: 0, n_mutated: 0, category: "WT", label: "WT", window_start: 94 },
    { aligned_sequence: "", reference_sequence: "", frequency: 0.12, n_deleted: 0, n_inserted: 0, n_mutated: 0, category: "OTHER", label: "Other", window_start: 94 },
  ],
  base_editing: null,
  hdr: null,
  warnings: [],
  trace_file: "traces/0.json",
  qc: {
    sample_id: "s1", qc_status: "PASS", failure_mode: "NONE", genotype_classification: "POLYCLONAL_MOSAIC", clone_action: "DISCARD",
    confidence_score: 1, passes_gate: true,
    reasons: ["[qc_status] High analytical quality (SNR 22.2, Phred 39.4, R² 0.90)", "[clone_action] Polyclonal mosaic population"],
    metrics_summary: {}, timestamp: "2026-09-24T10:00:00Z",
  },
  biology: { cut_site_cdna: 492, cut_location: "EXONIC", knockout: null, edits: [], notes: ["Cut placed by matching the guide to the cDNA (genomic sequence unavailable)"] },
} as unknown as RecordSample;

export const koRecord = {
  id: "mug12rka-9c156a",
  name: "ELANE knockout example",
  created_at: "2026-09-24T10:00:00Z",
  mode: "KNOCKOUT",
  settings: { guide: "CTGCGCGGAGGCCACTTCTG", pam: "NGG", base_editor: null, donor_sequence: null, sample_source: "CLONE" },
  target: { query: "ELANE", transcript_id: "ENST00000263621", gene_symbol: "ELANE", uniprot_accession: "P08246", status: "RESOLVED", message: null },
  core: {
    version: 1, mode: "KNOCKOUT", pam: "NGG", hdr_design: null,
    guide_hit: { strand: "-", protospacer_start: 111, protospacer_end: 131, pam_start: 108, cut_index: 114, guide: "CTGCGCGGAGGCCACTTCTG", pam_stripped: false },
    reference: { sample_id: "wt", file_name: "elane/M1_knockout_exon2/M1_01_WT_control.ab1", base_calls: "A".repeat(589), trace_file: "traces/reference.json" },
  },
  samples: [koSample],
} as unknown as AnalysisRecord;

export const beSample = {
  ...koSample,
  base_editing: {
    editor: "CBE", window_start: 4, window_end: 8, target_conversion: 0.6, bystander_max: 0.02,
    positions: Array.from({ length: 20 }, (_, i) => ({
      protospacer_position: i + 1, reference_index: 120 + i, reference_base: i === 4 ? "C" : "A",
      fractions: i === 4 ? { A: 0, C: 0.4, G: 0, T: 0.6 } : { A: 0.97, C: 0.01, G: 0.01, T: 0.01 },
      converted_fraction: i === 4 ? 0.6 : 0, is_source_base: i === 4, in_window: i >= 3 && i <= 7,
    })),
  },
} as unknown as RecordSample;

export const beRecord = { ...koRecord, mode: "BASE_EDITING", settings: { ...koRecord.settings, base_editor: { type: "CBE", window_start: 4, window_end: 8 } }, samples: [beSample] } as unknown as AnalysisRecord;

export const hdrSample = {
  ...koSample,
  hdr: {
    hdr_fraction: 0.34, wt_fraction: 0.4, indel_fraction: 0.26, indel_efficiencies: { "0": 0.4, "-1": 0.24 }, r_squared: 0.97,
    design: { donor_orientation: "sense", left_arm_length: 52, right_arm_length: 45, ref_start: 149, ref_end: 152, insert: "TGC", hdr_sequence: "", intended_edits: [{ reference_index: 149, ref: "G", alt: "T" }, { reference_index: 151, ref: "G", alt: "C" }], net_length_change: 0 },
  },
} as unknown as RecordSample;

export const hdrRecord = { ...koRecord, mode: "HDR", samples: [hdrSample] } as unknown as AnalysisRecord;

export const peRecord = {
  ...koRecord,
  mode: "PRIME_EDITING",
  core: { ...koRecord.core, peg_design: { pbs_length: 13, rtt_length: 16, rtt_homology_length: 13, edit: (hdrSample as any).hdr.design } },
  samples: [hdrSample],
} as unknown as AnalysisRecord;
