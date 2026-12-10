import type { CellLineEvidence, Issue, PairedReadConcordance, ReadFit, RescueProtocol, SampleSource, SangerQcDecision } from "@tracepulse/rules";

export type { Issue, RescueProtocol, SampleSource };
import type { BiologicalAssessmentReport, CutCoverage, CutRegionKind, EditConsequence, GateRejectionReport, KnownVariant, RegulatoryFeature } from "@tracepulse/annotation";

export type { KnownVariant, RegulatoryFeature };
import type { SoftwareVersion } from "./version.js";
export type { SoftwareVersion };
export type { GeneSuggestion, Species } from "@tracepulse/annotation";

export type EditingMode = "KNOCKOUT" | "BASE_EDITING" | "HDR" | "PRIME_EDITING";
export type Nucleotide = "A" | "C" | "G" | "T";

export interface GuideHit {
  strand: "+" | "-";
  protospacer_start: number; // 0-based, reference read coords
  protospacer_end: number;   // exclusive
  pam_start: number;
  cut_index: number;         // first base 3' of the cut on the read + strand
  guide: string;             // normalised protospacer actually matched (no PAM)
  pam_stripped: boolean;
}

export interface AlleleRow {
  aligned_sequence: string;    // edited allele, '-' for deleted bases
  reference_sequence: string;  // reference, '-' opposite inserted bases
  frequency: number;           // 0..1
  n_deleted: number;
  n_inserted: number;
  n_mutated: number;
  category: "WT" | "INDEL" | "HDR" | "OTHER"; // "HDR" = the templated edit (donor or pegRNA)
  label: string;               // "WT", "-3", "+1", "HDR", "PE", "Other"
  window_start: number;        // reference read index of the first column (shared by all rows)
}

export interface BaseEditPosition {
  protospacer_position: number;     // 1..len, 1 = PAM-distal
  reference_index: number;          // 0-based read index
  reference_base: string;           // protospacer-strand base
  fractions: Record<Nucleotide, number>; // protospacer-strand 4-channel fractions (edited)
  converted_fraction: number;       // 0..1, only non-zero where reference_base is the editor's source base
  is_source_base: boolean;
  in_window: boolean;
}

export interface BaseEditResult {
  editor: "CBE" | "ABE";
  window_start: number;
  window_end: number;
  target_conversion: number;
  bystander_max: number;
  positions: BaseEditPosition[];
}

export interface IntendedEdit { reference_index: number; ref: string; alt: string }

export interface HdrDesign {
  donor_orientation: "sense" | "antisense";
  left_arm_length: number;
  right_arm_length: number;
  ref_start: number;           // replaced reference interval [ref_start, ref_end)
  ref_end: number;
  insert: string;              // donor bases replacing that interval
  hdr_sequence: string;        // full reference read with the donor edit applied
  intended_edits: IntendedEdit[];
  net_length_change: number;
}

export interface PegDesign {
  pbs_length: number;
  rtt_length: number;
  rtt_homology_length: number;
  edit: HdrDesign;             // the pegRNA edit, described like a donor edit
}

/** Templated-edit quantification; used for HDR and for prime editing (the pegRNA edit). */
export interface HdrResult {
  hdr_fraction: number;
  wt_fraction: number;
  indel_fraction: number;
  indel_efficiencies: Record<string, number>; // includes "0" (unedited); sums to 1 - hdr_fraction
  r_squared: number;
  design: HdrDesign;
}

export interface TraceMetricStateV2 {
  sample_id: string;
  mean_phred_score: number;
  min_phred_in_window: number;
  signal_to_noise_ratio: number;
  peak_spacing_stdev: number;
  uncalled_secondary_peaks_ratio: number;
  deconvolution_r_squared: number | null;
  predicted_indel_efficiencies: Record<string, number>;
  editing_mode: EditingMode;
  base_edit_target_conversion: number | null;
  base_edit_bystander_max: number | null;
  hdr_efficiency: number | null;
  prime_edit_efficiency: number | null;
}

export interface SampleError { code: "UNREADABLE_FILE" | "OPPOSITE_ORIENTATION" | "WINDOW_TOO_SHORT" | "ANALYSIS_FAILED"; message: string }

/** Reverse read of the same clone; coordinates refer to that read and the reverse reference. */
export interface PairedRead {
  file_name: string;
  trace_file: string;
  seq_offset: number;
  cut_index_edited: number;
  cut_index_reference: number;
  forward_fit?: ReadFit;   // each read fitted alone, for the rule engine's agreement check
  reverse_fit?: ReadFit;
}

export interface CoreSample {
  sample_id: string;
  file_name: string;
  error: SampleError | null;
  metric_state: TraceMetricStateV2 | null;
  alignment: { seq_offset: number; cut_index_edited: number; cut_index_reference: number; window_start: number; window_end: number; qc_region_start: number; qc_region_end: number } | null;
  indel_distribution: Record<string, number>;
  knockout_score: number | null;
  alleles: AlleleRow[];
  base_editing: BaseEditResult | null;
  hdr: HdrResult | null;
  warnings: string[];
  trace_file: string | null;   // "traces/<n>.json", relative to the analysis dir
  paired_read: PairedRead | null; // reverse read fitted jointly with this one (knockout only)
  excision_fraction: number | null; // two guides: share of alleles missing the segment between the cuts
  per_cut_indels?: Record<string, Record<string, number>> | null; // two guides: which cut each allele was edited at
  dsp_retry?: DspRetry | null; // set by the server when the rule engine's adaptive controller re-ran the fit
}

/** A second decomposition pass with tuned settings; its result replaced the first when improved. */
export interface DspRetry {
  shift_range: [number, number];
  window_length: number;
  reason: string;
  r_squared_before: number;
  r_squared_after: number | null;
  improved: boolean;
}

export interface AnalysisCore {
  version: 1;
  mode: EditingMode;
  pam: string;
  guide_hit: GuideHit;
  guide_hit_2: GuideHit | null; // second guide, always downstream of guide_hit on the read
  hdr_design: HdrDesign | null; // HDR donor edit, or the pegRNA edit in PRIME_EDITING
  peg_design: PegDesign | null;
  reference: { sample_id: string; file_name: string; base_calls: string; trace_file: string };
  reverse_reference: { sample_id: string; file_name: string; base_calls: string; trace_file: string; guide_hit: GuideHit } | null;
  samples: CoreSample[];
}

export interface ViewerTrace {
  sample_id: string;
  length: number;
  channels: Record<Nucleotide, number[]>;
  base_calls: string;
  phred_scores: number[];
  peak_locations: number[];
}

export interface AnalysisTarget {
  query: string;
  /** Ensembl species name, e.g. "mus_musculus". Absent on records made before other species; read those as human. */
  species?: string;
  transcript_id: string | null;
  gene_symbol: string | null;
  uniprot_accession: string | null;
  status: "RESOLVED" | "UNRESOLVED";
  message: string | null;
}

/** Where the cut lies on the chromosome, relative to the analysed transcript, and what Ensembl annotates there. */
export interface CutRegion {
  kind: CutRegionKind;
  chromosome: string;
  position: number | null;               // first base 3' of the cut on the transcript's strand, 1-based
  distance_to_transcript: number | null; // bases upstream of the start site, or past the 3' end; null inside the transcript
  regulatory_features: RegulatoryFeature[] | null; // Ensembl Regulatory Build; null when it was not looked up
}

export interface SampleBiology {
  cut_site_cdna: number | null;
  /** Records made before promoter cuts were told apart call every non-exonic cut INTRONIC. */
  cut_location: CutRegionKind | "UNMAPPED";
  cut_region?: CutRegion | null;
  knockout: BiologicalAssessmentReport | GateRejectionReport | null;
  edits: EditConsequence[];
  notes: string[];
}

export interface RecordSample extends CoreSample {
  qc: SangerQcDecision | null;
  biology: SampleBiology | null;
  rescue?: RescueProtocol | null; // wet-lab steps for a failed or marginal read
  paired_concordance?: PairedReadConcordance | null; // rule engine: do the forward and reverse reads agree?
  assessment?: LlmAssessment | null; // the written assessment, drafted on request
}

export interface LlmAssessment {
  text: string;
  model: string;
  created_at: string;
  grounded: boolean;   // passed the rule engine's grounding verifier
  issues: string[];    // what the verifier could not find in the facts
}

export interface AnalysisSettings {
  guide: string;
  guide2: string | null;
  pam: string;
  base_editor: { type: "CBE" | "ABE"; window_start: number; window_end: number } | null;
  donor_sequence: string | null;
  pegrna_extension: string | null;
  /** A single-cell derived clone, or a pool of edited cells; the rule engine judges the reads accordingly. */
  sample_source: SampleSource;
  cell_line?: string | null;    // as typed on the form
  locus_copies?: number | null; // copies of the locus set by hand; overrides DepMap
  uniprot?: string | null;      // UniProt accession typed on the form; absent on older records
}

/** Cellosaurus identity and DepMap evidence for the analysis's cell line, with the rule engine's notes. */
export interface CellLineRecord extends CellLineEvidence {
  accession: string | null;     // Cellosaurus
  depmap_id: string | null;
  disease: string | null;
  locus: { chromosome: string; position: number } | null;
  genotype_copies: number | null; // copies the rule engine used for genotypes; null means 2
  ploidy?: GenomePloidy | null;    // the line's genome ploidy, e.g. near-triploid
  issues: Issue[];
}

/** How many copies of its genome a cell line carries, as a word and a number. */
export interface GenomePloidy {
  label: string;  // "near-haploid", "hypotriploid", "near-triploid"…
  copies: number; // the most common copy number across the genome
  source: "DepMap" | "literature";
}

export interface AnalysisRecord {
  id: string;
  name: string;
  created_at: string;
  /** TracePulse version and commit that made the analysis; absent on analyses made before it was recorded. */
  software?: SoftwareVersion;
  mode: EditingMode;
  settings: AnalysisSettings;
  target: AnalysisTarget | null;
  core: Omit<AnalysisCore, "samples">;
  samples: RecordSample[];
  design_checks?: Issue[]; // the rule engine's pre-flight design checks
  cohort_issues?: Issue[]; // the rule engine's plate-level anomalies
  cell_line?: CellLineRecord | null;
  /** Which of the gene's transcripts the cut reaches, with the rule engine's note (null when unknown). */
  transcript_coverage?: TranscriptCoverage | null;
}

/** One of the .ab1 files an analysis was run with, so it can be run again. */
export interface AnalysisInput {
  role: "reference" | "reference_reverse" | "sample";
  file_name: string; // as uploaded
  name: string;      // as stored, for /api/analyses/:id/inputs/:name
}

/**
 * Where a running analysis is, in the order the server works:
 * waiting for a free engine, fitting the traces, re-fitting the poor ones, resolving the gene,
 * looking up the cell line, judging each sample, the checks across samples, saving.
 */
export type JobStage = "queued" | "engine" | "refit" | "target" | "cell_line" | "samples" | "checks" | "saving";

/** The answer to GET /api/analyses/:id/status. */
export interface JobStatus {
  status: "running" | "done" | "failed";
  /** The stage a running analysis is in; null once it is done or has failed. */
  stage: JobStage | null;
  /** Why it failed: what the request would have been answered with had it waited. */
  error?: { status: number; code: string; message: string };
}

export interface AnalysisSummary {
  id: string;
  name: string;
  created_at: string;
  mode: EditingMode;
  sample_count: number;
  failed_count: number;
  gene_symbol: string | null;
}

export interface SequenceFeature {
  id: string;
  kind: "exon" | "cds" | "guide" | "pam" | "cut" | "edit" | "window" | "domain" | "residue" | "amplicon";
  start: number; // 0-based, inclusive
  end: number;   // exclusive; equal to start for point features (cut)
  strand: 1 | -1 | 0;
  label: string;
}

export interface SequenceTrack {
  kind: "dna" | "protein";
  name: string;
  sequence: string;
  features: SequenceFeature[];
  translation: { start: number; end: number } | null; // CDS interval to translate (dna only)
}

export interface SequenceContext {
  amplicon: SequenceTrack;
  genomic: SequenceTrack | null; // the genome around the cut; rescue primers are designed on it
  transcript: SequenceTrack | null;
  protein: SequenceTrack | null;
  notes: string[];
}

export interface Primer { sequence: string; start: number; length: number; tm: number; gc_percent: number }

/** Where rescue primers were designed: the genomic region around the cut, or the reference read. */
export interface PrimerTemplate {
  source: "genomic" | "read";
  name: string;
  length: number;
  note: string | null; // why the read was used instead of the genome
}

/** Rescue primer pair on the template; the product spans the cut. */
export interface PrimerPair {
  forward: Primer;
  reverse: Primer;
  product_size: number;
  penalty: number;
  cut_distance_forward: number;
  cut_distance_reverse: number;
}

/** Predicted structure for the target, with model confidence at the cut residue. */
export interface PredictedModel {
  source: "AlphaFold" | "ESMFold";
  id: string;
  model_url: string;
  mean_plddt: number;
  cut_residue: number | null;
  cut_residue_plddt: number | null;
  cut_residue_band: "VERY_HIGH" | "CONFIDENT" | "LOW" | "VERY_LOW" | null;
  ptc_residue: number | null; // premature stop of the dominant frameshift allele
  rule_notes: Issue[];          // what the model's confidence says about the knockout alleles
}

/** Body of POST /api/checks/design: the form's design, checked by the rule engine before upload. */
export interface DesignCheckInput {
  token: string;
  guide: string;
  mode: EditingMode;
  donor?: string;
  pegrna_extension?: string;
  editor?: "CBE" | "ABE";
  window_start?: number;
  window_end?: number;
}

/** ESMFold prediction of the top edited allele's protein, shown beside the wild-type model. */
export interface AlleleStructure {
  allele: string | null;     // indel of the most frequent edited allele, e.g. "-1"
  frequency: number | null;
  residues: number | null;   // length of the mutant protein up to its stop
  model: { id: string; source: "ESMFold"; pdb_data: string; mean_plddt: number } | null;
  cut_residue: number | null;
  ptc_residue: number | null;
  message: string | null;    // why there is no model
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

/** Model settings as stored on disk, API key included; never sent to the browser. */
export interface StoredLlmSettings {
  provider: "anthropic" | "openai_compatible";
  base_url: string | null;
  model: string | null;
  api_key: string | null;
  updated_at: string;
}

/** Model settings as the browser sees them: everything but the key. */
/** GET /api/site: what kind of server this is. */
export interface SiteInfo {
  public: boolean;
  /** Days an analysis is kept on a public server; null on a private one. */
  retention_days: number | null;
  imprint_url: string | null;
  privacy_url: string | null;
  cite_url: string | null;
  source_url: string | null;
}

export interface LlmSettingsView {
  provider: "anthropic" | "openai_compatible";
  base_url: string | null;
  model: string | null;
  /** Whether a key is stored here. A local endpoint does not need one. */
  api_key_set: boolean;
  /** True when the settings come from the environment rather than from this file. */
  from_environment: boolean;
  updated_at: string | null;
  presets: {
    id: string;
    label: string;
    provider: "anthropic" | "openai_compatible";
    base_url: string | null;
    example_model: string;
    note: string;
  }[];
}

export type { CutCoverage, CutPlacement, TranscriptHit } from "@tracepulse/annotation";

/** Where the cut falls across the gene's transcripts, and what the rule engine makes of it. */
export interface TranscriptCoverage {
  coverage: CutCoverage;
  note: Issue | null;
}

/** Reply from /api/checks/transcripts; message explains an empty answer. */
export interface TranscriptCoverageReply {
  coverage: CutCoverage | null;
  note: Issue | null;
  message: string | null;
}
