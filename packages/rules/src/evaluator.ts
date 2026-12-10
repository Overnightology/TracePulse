/**
 * Sanger Quality Control & Genotype Decision Evaluator (rule engine)
 *
 * Implements the the quality gate decision logic evaluating TraceMetricState
 * against SangerQcRubric.
 */

import { DecisionEngine } from "./sdk/index.js";
import {
  CloneAction,
  FailureMode,
  GenotypeClassification,
  MetricsSummary,
  QcMetricCheck,
  QcStatus,
  SangerQcDecision,
  SangerQcRubric,
  TraceMetricState,
} from "./schema.js";

export interface EvaluatorOptions {
  gateThreshold?: number;
  targetGoal?: "BIALLELIC_KO" | "ANY_EDIT" | "VALIDATE_SEQUENCE";
  /** Copies of the target locus in this cell line (e.g. 1 in HAP1); unset means 2. */
  copyNumber?: number | null;
  /**
   * Whether the cut falls in coding sequence. Reading frame only means something for a
   * coding edit: a promoter or intronic deletion of three bases is not "in frame", and
   * one of 42 bases is not either. Unset means the cut has not been placed, and the
   * frame-based rules apply as before.
   */
  cutInCoding?: boolean | null;
  /**
   * What each read was taken from: a single-cell derived clone, or a pool of edited cells.
   * A pool is expected to hold many alleles, so its reads are not judged as clones: no
   * genotype per copy, no clone action, and a mixture is not a contamination. Unset means CLONE.
   */
  sampleSource?: SampleSource;
}

export type SampleSource = "CLONE" | "POOL";

export interface ParsedIndelMetrics {
  wt_efficiency: number;
  frameshift_efficiency: number;
  in_frame_efficiency: number;
  total_indel_efficiency: number;
  total_efficiency: number;
  dominant_indel: { shift: number; efficiency: number } | null;
  non_zero_allele_count: number;
}

export const QC_THRESHOLDS = {
  SNR_FAIL: 10.0,
  SNR_WARN: 20.0,
  PHRED_MEAN_FAIL: 20.0,
  PHRED_MEAN_WARN: 30.0,
  PHRED_MIN_FAIL: 12.0,
  PHRED_MIN_WARN: 20.0,
  STDEV_WARN: 3.5,
  STDEV_FAIL: 5.0,
  R2_FAIL: 0.40,
  R2_WARN: 0.70,
  SEC_PEAK_WARN: 0.25,
  SEC_PEAK_POLY: 0.35,
} as const;

/**
 * Each read-quality metric against the warn and fail thresholds classifyQc applies, so a
 * verdict can be traced to the numbers behind it. The verdict can still PASS with a metric
 * at "warn" when one of classifyQc's pass exceptions applies.
 */
export function qcMetricChecks(s: TraceMetricState): QcMetricCheck[] {
  const m = parseIndelEfficiencies(s.predicted_indel_efficiencies);
  const T = QC_THRESHOLDS;
  const check = (key: QcMetricCheck["key"], value: number | null, direction: "min" | "max", warn: number, fail: number | null, applies = true): QcMetricCheck => {
    // Same comparisons as classifyQc, which warns on secondary peaks at the threshold itself
    const misses = (x: number) =>
      direction === "min" ? value! < x : key === "uncalled_secondary_peaks_ratio" ? value! >= x : value! > x;
    const status = value === null || !applies ? "not_applicable" : fail !== null && misses(fail) ? "fail" : misses(warn) ? "warn" : "pass";
    return { key, value, direction, warn, fail, status };
  };
  const r2 = s.deconvolution_r_squared;
  return [
    check("mean_phred_score", s.mean_phred_score, "min", T.PHRED_MEAN_WARN, T.PHRED_MEAN_FAIL),
    check("min_phred_in_window", s.min_phred_in_window, "min", T.PHRED_MIN_WARN, T.PHRED_MIN_FAIL),
    check("signal_to_noise_ratio", s.signal_to_noise_ratio, "min", T.SNR_WARN, T.SNR_FAIL),
    check("peak_spacing_stdev", s.peak_spacing_stdev, "max", 3.0, T.STDEV_FAIL),
    check("uncalled_secondary_peaks_ratio", s.uncalled_secondary_peaks_ratio, "max", T.SEC_PEAK_WARN, null),
    // The fit only warns once there are enough edits to fit (>= 15% indels)
    check("deconvolution_r_squared", r2, "min", T.R2_WARN, T.R2_FAIL, r2 !== null && (r2 < T.R2_FAIL || m.total_indel_efficiency >= 0.15)),
  ];
}

const MIN_ALLELE = 0.08;
const COPY_TOLERANCE = 0.1;

export interface CopyNumberCall {
  genotype: GenotypeClassification;
  reason: string;
  /** More distinct alleles than the locus has copies: the well holds more than one clone. */
  mixed: boolean;
}

/**
 * Knockout genotype from the allele mixture when the locus does not have 2 copies. A clone
 * carries at most `copies` alleles, each near a multiple of 1/copies: three alleles at 33% are
 * one triploid clone, while two alleles in a haploid line must be two clones. Returns null when
 * the copy number is 2 or unknown, or the mixture fits no whole number of copies, so the
 * diploid rules apply unchanged.
 */
export function copyNumberGenotype(s: TraceMetricState, copies: number | null | undefined): CopyNumberCall | null {
  if (!copies || copies === 2 || copies < 1 || (s.editing_mode && s.editing_mode !== "KNOCKOUT")) return null;
  const entries = Object.entries(s.predicted_indel_efficiencies ?? {});
  const total = entries.reduce((a, [, v]) => a + Math.max(0, v), 0);
  if (total <= 0) return null;
  const alleles = entries
    .map(([k, v]) => ({ shift: parseInt(k.replace(/^\+/, ""), 10) || 0, frac: Math.max(0, v) / total }))
    .filter((a) => a.frac >= MIN_ALLELE);
  const n = alleles.length;
  const label = copies === 1 ? "1 copy" : `${copies} copies`;
  if (n > copies) {
    return { genotype: "POLYCLONAL_MOSAIC", reason: `${n} alleles above ${MIN_ALLELE * 100}% but the locus has ${label} in this cell line, so the well holds more than one clone`, mixed: true };
  }
  const counts = alleles.map((a) => ({ ...a, k: Math.round(a.frac * copies) }));
  if (counts.some((a) => a.k < 1 || Math.abs(a.frac - a.k / copies) > COPY_TOLERANCE) || counts.reduce((x, a) => x + a.k, 0) !== copies) return null;
  const wt = counts.filter((a) => a.shift === 0).reduce((x, a) => x + a.k, 0);
  const fs = counts.filter((a) => a.shift !== 0 && Math.abs(a.shift) % 3 !== 0).reduce((x, a) => x + a.k, 0);
  const inFrame = copies - wt - fs;
  const of = (k: number) => `${k} of ${copies}`;
  if (wt === copies) return { genotype: "UNEDITED_WILD_TYPE", reason: `All ${label} unedited`, mixed: false };
  if (fs === copies) return { genotype: "BIALLELIC_FRAME_SHIFT_KO", reason: `Frameshifts on all ${label} of the locus`, mixed: false };
  if (wt > 0 && fs > 0 && inFrame === 0) return { genotype: "HETEROZYGOUS_KO_WT", reason: `Frameshift on ${of(fs)} copies, ${of(wt)} unedited`, mixed: false };
  if (wt === 0 && fs === 0) return { genotype: "IN_FRAME_EDIT_ONLY", reason: `In-frame indels on all ${label}`, mixed: false };
  return null;
}

/** Whether a failed read failed because the sample is mixed rather than badly read. */
function failedBecauseMixed(s: TraceMetricState, m: ParsedIndelMetrics, pool: boolean): boolean {
  return !pool && diagnoseFailureMode(s, m, pool).value === "POLYCLONAL_CONTAMINATION";
}

/**
 * Genotype of an edit outside the coding sequence, such as a promoter deletion. What
 * matters is whether every copy of the locus carries the edit, not the reading frame.
 */
function nonCodingGenotype(m: ParsedIndelMetrics): { value: GenotypeClassification; reason: string } | null {
  const edited = m.total_indel_efficiency;
  if (edited < MIN_ALLELE) return null; // unedited; the shared rules read it the same way
  if (m.non_zero_allele_count > 2) return null; // more alleles than a clone can carry
  if (edited >= 0.85) {
    return {
      value: "NON_CODING_EDIT_ALL_COPIES",
      reason: `Edit outside the coding sequence on every copy (${(edited * 100).toFixed(1)}%); reading frame does not apply`,
    };
  }
  if (m.wt_efficiency >= 0.30 && m.wt_efficiency <= 0.70 && edited >= 0.30 && edited <= 0.70) {
    return {
      value: "NON_CODING_EDIT_WITH_WT",
      reason: `Edit outside the coding sequence on some copies (${(edited * 100).toFixed(1)}%), unedited ${(m.wt_efficiency * 100).toFixed(1)}%; reading frame does not apply`,
    };
  }
  return null;
}

export function parseIndelEfficiencies(rawEfficiencies: Record<string, number> = {}): ParsedIndelMetrics {
  const entries = Object.entries(rawEfficiencies);
  if (entries.length === 0) {
    return { wt_efficiency: 1.0, frameshift_efficiency: 0.0, in_frame_efficiency: 0.0, total_indel_efficiency: 0.0, total_efficiency: 1.0, dominant_indel: null, non_zero_allele_count: 0 };
  }

  const sumRaw = entries.reduce((acc, [, val]) => acc + (val > 0 ? val : 0), 0);
  const isPercentage = sumRaw > 1.5 || entries.some(([, val]) => val > 1.0);
  const scaleDivisor = isPercentage ? 100.0 : 1.0;

  let wt_efficiency = 0.0;
  let frameshift_efficiency = 0.0;
  let in_frame_efficiency = 0.0;
  let dominant_indel: { shift: number; efficiency: number } | null = null;
  let non_zero_allele_count = 0;

  for (const [key, rawVal] of entries) {
    const val = Math.max(0, rawVal / scaleDivisor);
    const cleanedKey = key.trim().replace(/^\+/, "");
    const shift = parseInt(cleanedKey, 10);

    if (isNaN(shift) || shift === 0 || key.toUpperCase() === "WT") {
      wt_efficiency += val;
    } else {
      if (val >= 0.03) non_zero_allele_count++;
      if (!dominant_indel || val > dominant_indel.efficiency) dominant_indel = { shift, efficiency: val };
      if (Math.abs(shift) % 3 === 0) in_frame_efficiency += val;
      else frameshift_efficiency += val;
    }
  }

  let total_indel_efficiency = frameshift_efficiency + in_frame_efficiency;
  let total_efficiency = wt_efficiency + total_indel_efficiency;

  if (total_efficiency > 0.001) {
    wt_efficiency /= total_efficiency;
    frameshift_efficiency /= total_efficiency;
    in_frame_efficiency /= total_efficiency;
    total_indel_efficiency /= total_efficiency;
    total_efficiency = 1.0;
  }

  return { wt_efficiency, frameshift_efficiency, in_frame_efficiency, total_indel_efficiency, total_efficiency, dominant_indel, non_zero_allele_count };
}

interface RuleVerdict<T> {
  value: T;
  reason: string;
}

function isWildTypeMix(m: ParsedIndelMetrics): boolean {
  return m.total_indel_efficiency < 0.05 || m.wt_efficiency >= 0.9;
}

/**
 * Outcome of a pool of edited cells: the share of alleles carrying the edit, split the way
 * the editing type is read. Many alleles at once is what a pool looks like, so no clone
 * genotype is called from them.
 */
function poolOutcome(s: TraceMetricState, m: ParsedIndelMetrics): RuleVerdict<GenotypeClassification> {
  const p = (x: number) => `${(x * 100).toFixed(1)}%`;
  if (s.editing_mode === "BASE_EDITING") {
    const conv = s.base_edit_target_conversion ?? 0;
    return conv < 0.05
      ? { value: "UNEDITED_WILD_TYPE", reason: `Pool: target conversion ${p(conv)}, no editing detected` }
      : { value: "EDITED_POOL", reason: `Pool: target conversion ${p(conv)}, highest bystander ${p(s.base_edit_bystander_max ?? 0)}` };
  }
  if (s.editing_mode === "HDR" || s.editing_mode === "PRIME_EDITING") {
    const name = s.editing_mode === "PRIME_EDITING" ? "prime edit" : "HDR";
    const h = (s.editing_mode === "PRIME_EDITING" ? s.prime_edit_efficiency : s.hdr_efficiency) ?? 0;
    return h < 0.05 && m.total_indel_efficiency < 0.05
      ? { value: "UNEDITED_WILD_TYPE", reason: `Pool: ${name} ${p(h)}, indels ${p(m.total_indel_efficiency)}, no editing detected` }
      : { value: "EDITED_POOL", reason: `Pool: ${name} ${p(h)}, indels ${p(m.total_indel_efficiency)}` };
  }
  if (isWildTypeMix(m)) {
    return { value: "UNEDITED_WILD_TYPE", reason: `Pool: unedited ${p(m.wt_efficiency)}, indels ${p(m.total_indel_efficiency)}, no editing detected` };
  }
  return {
    value: "EDITED_POOL",
    reason: `Pool: indels ${p(m.total_indel_efficiency)} (frameshift ${p(m.frameshift_efficiency)}, in-frame ${p(m.in_frame_efficiency)}), unedited ${p(m.wt_efficiency)}`,
  };
}

/**
 * Single source of truth for trace QC status, shared by every rubric dimension.
 * A null R² means no WT reference was supplied, so deconvolution-based checks are skipped
 * and the trace can at best reach WARN_MARGINAL_QUALITY.
 */
function classifyQc(s: TraceMetricState, m: ParsedIndelMetrics): RuleVerdict<QcStatus> {
  const r2 = s.deconvolution_r_squared;
  const isWildType = isWildTypeMix(m);
  const isHighConfidenceKO = r2 !== null && m.frameshift_efficiency >= 0.85 && r2 >= 0.85;

  // Hard failure criteria
  if (s.signal_to_noise_ratio < QC_THRESHOLDS.SNR_FAIL) {
    return { value: "FAIL_UNREADABLE", reason: `Severe SNR collapse (${s.signal_to_noise_ratio.toFixed(1)} < ${QC_THRESHOLDS.SNR_FAIL.toFixed(1)})` };
  }
  if (s.mean_phred_score < QC_THRESHOLDS.PHRED_MEAN_FAIL) {
    return { value: "FAIL_UNREADABLE", reason: `Sub-standard mean Phred score (${s.mean_phred_score.toFixed(1)} < ${QC_THRESHOLDS.PHRED_MEAN_FAIL.toFixed(1)})` };
  }
  if (s.min_phred_in_window < QC_THRESHOLDS.PHRED_MIN_FAIL) {
    return { value: "FAIL_UNREADABLE", reason: `Critical localized quality crash (min window Phred ${s.min_phred_in_window.toFixed(1)} < ${QC_THRESHOLDS.PHRED_MIN_FAIL.toFixed(1)})` };
  }
  if (s.peak_spacing_stdev > QC_THRESHOLDS.STDEV_FAIL) {
    return { value: "FAIL_UNREADABLE", reason: `High peak spacing irregularity (stdev ${s.peak_spacing_stdev.toFixed(2)} > ${QC_THRESHOLDS.STDEV_FAIL.toFixed(1)})` };
  }
  if (r2 !== null && r2 < QC_THRESHOLDS.R2_FAIL) {
    return { value: "FAIL_UNREADABLE", reason: `Deconvolution failure on trace (R² ${r2.toFixed(2)} < ${QC_THRESHOLDS.R2_FAIL.toFixed(2)})` };
  }

  // Pass exception A: compound heterozygous KO; mixed peaks depress Phred but the fit resolves them cleanly
  if (
    isHighConfidenceKO &&
    s.signal_to_noise_ratio >= 12.0 &&
    s.mean_phred_score >= 25.0 &&
    s.min_phred_in_window >= QC_THRESHOLDS.PHRED_MIN_FAIL &&
    s.peak_spacing_stdev <= 3.0
  ) {
    return { value: "PASS", reason: `High-confidence compound heterozygous KO deconvolution (R² ${r2!.toFixed(2)}, SNR ${s.signal_to_noise_ratio.toFixed(1)})` };
  }

  // Pass exception B: clean WT trace with low-frequency baseline drift
  if (
    r2 !== null &&
    isWildType &&
    s.mean_phred_score >= 38.0 &&
    s.min_phred_in_window >= 30.0 &&
    s.signal_to_noise_ratio >= 12.0 &&
    s.peak_spacing_stdev <= 3.0 &&
    s.uncalled_secondary_peaks_ratio < 0.2 &&
    r2 >= 0.9
  ) {
    return { value: "PASS", reason: `High-quality wild-type sequence with minor baseline drift (Phred ${s.mean_phred_score.toFixed(1)}, R² ${r2.toFixed(2)})` };
  }

  const warnTriggers: string[] = [];
  if (s.signal_to_noise_ratio < QC_THRESHOLDS.SNR_WARN) {
    warnTriggers.push(`marginal SNR (${s.signal_to_noise_ratio.toFixed(1)} < ${QC_THRESHOLDS.SNR_WARN.toFixed(1)})`);
  }
  if (s.mean_phred_score < QC_THRESHOLDS.PHRED_MEAN_WARN) {
    warnTriggers.push(`moderate mean Phred (${s.mean_phred_score.toFixed(1)} < ${QC_THRESHOLDS.PHRED_MEAN_WARN.toFixed(1)})`);
  }
  if (s.min_phred_in_window < QC_THRESHOLDS.PHRED_MIN_WARN) {
    warnTriggers.push(`window Phred dip (${s.min_phred_in_window.toFixed(1)} < ${QC_THRESHOLDS.PHRED_MIN_WARN.toFixed(1)})`);
  }
  if (s.peak_spacing_stdev > 3.0) {
    warnTriggers.push(`mild peak spacing deviation (stdev ${s.peak_spacing_stdev.toFixed(2)} > 3.0)`);
  }
  if (s.uncalled_secondary_peaks_ratio >= QC_THRESHOLDS.SEC_PEAK_WARN) {
    warnTriggers.push(`elevated secondary peak ratio (${(s.uncalled_secondary_peaks_ratio * 100).toFixed(1)}% >= ${QC_THRESHOLDS.SEC_PEAK_WARN * 100}%)`);
  }
  if (r2 !== null && m.total_indel_efficiency >= 0.15 && r2 < QC_THRESHOLDS.R2_WARN) {
    warnTriggers.push(`sub-optimal deconvolution fit (R² ${r2.toFixed(2)} < ${QC_THRESHOLDS.R2_WARN.toFixed(2)})`);
  }
  if (r2 === null) {
    warnTriggers.push("no WT reference supplied; genotype cannot be deconvolved");
  }

  if (warnTriggers.length > 0) {
    return { value: "WARN_MARGINAL_QUALITY", reason: `Marginal trace parameters: ${warnTriggers.join(", ")}` };
  }

  return {
    value: "PASS",
    reason: `High analytical quality (SNR ${s.signal_to_noise_ratio.toFixed(1)}, Phred ${s.mean_phred_score.toFixed(1)}, R² ${r2!.toFixed(2)})`,
  };
}

/**
 * Diagnoses the most likely wet-lab failure mode for a trace that did not PASS.
 * Returns NONE when no specific physical pattern is recognised.
 */
function diagnoseFailureMode(s: TraceMetricState, m: ParsedIndelMetrics, pool = false): RuleVerdict<FailureMode> {
  const r2 = s.deconvolution_r_squared;

  if (s.peak_spacing_stdev > QC_THRESHOLDS.STDEV_FAIL) {
    return { value: "PRIMER_DIMER_SLIPPAGE", reason: `High peak spacing variance (stdev ${s.peak_spacing_stdev.toFixed(2)}) diagnostic of slippage or stutter` };
  }
  if (s.signal_to_noise_ratio < QC_THRESHOLDS.SNR_FAIL && s.mean_phred_score < 25.0) {
    return { value: "LOW_TEMPLATE_CONCENTRATION", reason: `Low SNR (${s.signal_to_noise_ratio.toFixed(1)}) and low signal intensity consistent with insufficient template DNA` };
  }
  if (
    r2 !== null &&
    s.min_phred_in_window < 15.0 &&
    r2 < 0.65 &&
    (s.uncalled_secondary_peaks_ratio >= 0.1 || s.min_phred_in_window < QC_THRESHOLDS.PHRED_MIN_FAIL)
  ) {
    return { value: "EARLY_DYE_BLOB", reason: `Localized peak distortion and deconvolution collapse (R² ${r2.toFixed(2)}) characteristic of unincorporated dye terminator blobs` };
  }
  if (s.min_phred_in_window < 15.0 && s.mean_phred_score - s.min_phred_in_window >= 15.0) {
    return { value: "SECONDARY_STRUCTURE_HAIRPIN", reason: `Localized quality crash (min ${s.min_phred_in_window.toFixed(1)} vs mean ${s.mean_phred_score.toFixed(1)}) indicating polymerase stalling at secondary structure` };
  }
  // A pool is a mixture by design, so mixed signal there is not a contamination of a clone
  if (
    !pool &&
    (s.uncalled_secondary_peaks_ratio >= QC_THRESHOLDS.SEC_PEAK_POLY ||
      (m.non_zero_allele_count >= 3 && s.uncalled_secondary_peaks_ratio >= QC_THRESHOLDS.SEC_PEAK_WARN))
  ) {
    return { value: "POLYCLONAL_CONTAMINATION", reason: `High secondary peak background (${(s.uncalled_secondary_peaks_ratio * 100).toFixed(1)}%) indicates mixed clonal population` };
  }
  if (s.signal_to_noise_ratio < 15.0) {
    return { value: "LOW_TEMPLATE_CONCENTRATION", reason: `Marginal SNR (${s.signal_to_noise_ratio.toFixed(1)}) indicative of low template yield` };
  }
  if (!pool && s.uncalled_secondary_peaks_ratio >= QC_THRESHOLDS.SEC_PEAK_WARN) {
    return { value: "POLYCLONAL_CONTAMINATION", reason: `Elevated secondary peaks (${(s.uncalled_secondary_peaks_ratio * 100).toFixed(1)}%) suggesting template heterogeneity` };
  }
  if (s.peak_spacing_stdev > QC_THRESHOLDS.STDEV_WARN) {
    return { value: "PRIMER_DIMER_SLIPPAGE", reason: `Spacing irregularity (stdev ${s.peak_spacing_stdev.toFixed(2)}) suggesting primer slippage` };
  }
  return { value: "NONE", reason: "No specific physical failure pattern identified" };
}

type SangerRubricType = typeof SangerQcRubric;
type SangerOutputType = { qc_status: QcStatus, failure_mode: FailureMode, genotype_classification: GenotypeClassification, clone_action: CloneAction };
export function createSangerQcDecisionEngine(options?: EvaluatorOptions): DecisionEngine<TraceMetricState, SangerRubricType, SangerOutputType> {
  const engine = new DecisionEngine<TraceMetricState, SangerRubricType, SangerOutputType>(SangerQcRubric, { gateThreshold: options?.gateThreshold ?? 0.85 });
  
  const parsedCache = new WeakMap<TraceMetricState, ParsedIndelMetrics>();
  const getMetrics = (s: TraceMetricState) => {
    if (!parsedCache.has(s)) parsedCache.set(s, parseIndelEfficiencies(s.predicted_indel_efficiencies));
    return parsedCache.get(s)!;
  };

  const pool = options?.sampleSource === "POOL";

  engine.registerRule("qc_status", (ctx) => classifyQc(ctx.input, getMetrics(ctx.input)));

  engine.registerRule("failure_mode", (ctx) => {
    const m = getMetrics(ctx.input);
    if (classifyQc(ctx.input, m).value === "PASS") {
      return { value: "NONE", reason: "Normal chromatogram signal profile without pathology" };
    }
    return diagnoseFailureMode(ctx.input, m, pool);
  });

  engine.registerRule("genotype_classification", (ctx) => {
    const s = ctx.input;
    const m = getMetrics(s);

    // A read that failed the gate for a technical reason supports no genotype, so none
    // is published. A read that failed because the sample is mixed is different: the
    // mixture is the finding, and it is reported.
    if (classifyQc(s, m).value === "FAIL_UNREADABLE" && !failedBecauseMixed(s, m, pool)) {
      return { value: "NOT_CALLED", reason: "The read failed the quality gate on read quality, so the genotype is withheld" };
    }

    // A pool has no genotype: it is described by how much of it carries each outcome.
    if (pool) return poolOutcome(s, m);

    // Reading frame says nothing about an edit outside the coding sequence.
    if (options?.cutInCoding === false && (!s.editing_mode || s.editing_mode === "KNOCKOUT")) {
      const nonCoding = nonCodingGenotype(m);
      if (nonCoding) return nonCoding;
    }

    if (s.editing_mode === "BASE_EDITING") {
      const conv = s.base_edit_target_conversion ?? 0;
      if (conv >= 0.85) return { value: "BASE_EDITED_HOMOZYGOUS", reason: "Target conversion >= 85%" };
      if (conv >= 0.35 && conv <= 0.65) return { value: "BASE_EDITED_HETEROZYGOUS", reason: "Target conversion between 35-65%" };
      if (conv < 0.10) return { value: "UNEDITED_WILD_TYPE", reason: "Target conversion < 10%" };
      return { value: "POLYCLONAL_MOSAIC", reason: "Target conversion is mosaic" };
    }
    
    if (s.editing_mode === "HDR" || s.editing_mode === "PRIME_EDITING") {
      const pe = s.editing_mode === "PRIME_EDITING";
      const name = pe ? "Prime edit" : "HDR";
      const h = (pe ? s.prime_edit_efficiency : s.hdr_efficiency) ?? 0;
      if (h >= 0.10) {
        if (h >= 0.85) return { value: pe ? "PRIME_EDITED_HOMOZYGOUS" : "HDR_HOMOZYGOUS", reason: `${name} >= 85%` };
        if (h >= 0.35 && h <= 0.65) {
          if (m.wt_efficiency >= 0.30) return { value: pe ? "PRIME_EDITED_HETEROZYGOUS" : "HDR_HETEROZYGOUS", reason: `${name} 35-65% and unedited >= 30%` };
          if (m.total_indel_efficiency >= 0.30) return { value: pe ? "PRIME_EDITED_WITH_INDEL" : "HDR_WITH_INDEL", reason: `${name} 35-65% and indels >= 30%` };
        }
        return { value: "POLYCLONAL_MOSAIC", reason: `${name} mosaic` };
      }
    }
    
    const byCopies = s.deconvolution_r_squared !== null ? copyNumberGenotype(s, options?.copyNumber) : null;
    if (byCopies) return { value: byCopies.genotype, reason: byCopies.reason };

    if (s.deconvolution_r_squared === null) {
      if (Object.keys(s.predicted_indel_efficiencies ?? {}).length === 0) {
        return { value: "UNEDITED_WILD_TYPE", reason: "No WT reference supplied; genotype cannot be deconvolved" };
      }
    }

    if (m.total_indel_efficiency < 0.05 || m.wt_efficiency >= 0.90) {
      const floorNote =
        m.total_indel_efficiency > 0.02 && m.total_indel_efficiency < MIN_ALLELE
          ? `; edited alleles total ${(m.total_indel_efficiency * 100).toFixed(1)}%, below the ${(MIN_ALLELE * 100).toFixed(0)}% floor this read can separate from noise, so unedited is the limit of the read rather than a measurement`
          : "";
      return { value: "UNEDITED_WILD_TYPE", reason: `WT allele dominant (${(m.wt_efficiency * 100).toFixed(1)}%), total indel edit ${(m.total_indel_efficiency * 100).toFixed(1)}%${floorNote}` };
    }
    const frameshiftRatioOfEdits = m.total_indel_efficiency > 0 ? m.frameshift_efficiency / m.total_indel_efficiency : 0;
    const r2 = s.deconvolution_r_squared ?? 1.0;
    
    if ((m.frameshift_efficiency >= 0.85 || (m.total_indel_efficiency >= 0.85 && frameshiftRatioOfEdits >= 0.85)) && r2 >= QC_THRESHOLDS.R2_WARN) {
      return { value: "BIALLELIC_FRAME_SHIFT_KO", reason: `Frameshift indels account for ${(m.frameshift_efficiency * 100).toFixed(1)}%${s.deconvolution_r_squared !== null ? ` with strong fit (R² ${s.deconvolution_r_squared.toFixed(2)})` : ""}` };
    }

    if (m.wt_efficiency >= 0.30 && m.wt_efficiency <= 0.70 && m.frameshift_efficiency >= 0.30 && m.frameshift_efficiency <= 0.70 && m.in_frame_efficiency < 0.20) {
      return { value: "HETEROZYGOUS_KO_WT", reason: `Biallelic balance: WT ${(m.wt_efficiency * 100).toFixed(1)}% and Frameshift ${(m.frameshift_efficiency * 100).toFixed(1)}%` };
    }

    if (m.total_indel_efficiency >= 0.15 && m.in_frame_efficiency / m.total_indel_efficiency >= 0.85 && m.frameshift_efficiency < 0.10) {
      return { value: "IN_FRAME_EDIT_ONLY", reason: `In-frame edits account for ${(m.in_frame_efficiency * 100).toFixed(1)}% of total mutations without frameshifts` };
    }

    // Outside the coding sequence the frame breakdown would mislead, so it is left out.
    return options?.cutInCoding === false
      ? {
          value: "POLYCLONAL_MOSAIC",
          reason: `Mixed alleles outside the coding sequence (unedited ${(m.wt_efficiency * 100).toFixed(1)}%, edited ${(m.total_indel_efficiency * 100).toFixed(1)}%)`,
        }
      : { value: "POLYCLONAL_MOSAIC", reason: `Mixed indel alleles (WT ${(m.wt_efficiency * 100).toFixed(1)}%, Frameshift ${(m.frameshift_efficiency * 100).toFixed(1)}%, In-Frame ${(m.in_frame_efficiency * 100).toFixed(1)}%)` };
  });

  engine.registerRule("clone_action", (ctx) => {
    const s = ctx.input;
    const m = getMetrics(s);
    const qc = classifyQc(s, m).value;

    if (qc === "FAIL_UNREADABLE") {
      // A mixed well reads badly however many times it is read, so it is discarded.
      // A read that failed on quality says nothing about the clone, so it is repeated
      // rather than the well being thrown away on a read that could not be called.
      if (pool) return { value: "NOT_APPLICABLE", reason: "The read failed the quality gate; a pool of edited cells has no clone to act on" };
      return failedBecauseMixed(s, m, pool)
        ? { value: "DISCARD", reason: "The read failed because the well holds more than one clone; reading it again will not change that" }
        : { value: "RE_SEQUENCE", reason: "The read failed the quality gate; nothing is known about this clone until it is read again" };
    }
    if (pool) return { value: "NOT_APPLICABLE", reason: "A pool of edited cells has no clone to act on" };
    if (qc !== "PASS" || s.deconvolution_r_squared === null) {
      return { value: "RE_SEQUENCE", reason: "Marginal quality metrics require confirmatory re-sequencing before expansion" };
    }

    const genotype = ctx.decisions["genotype_classification"];
    if (genotype === undefined) {
      throw new Error(
        "clone_action rule requires genotype_classification to be evaluated first. " +
        "Ensure rubric key order places genotype_classification before clone_action."
      );
    }

    if (genotype === "NON_CODING_EDIT_ALL_COPIES") {
      return { value: "PICK_AND_EXPAND", reason: "Every copy of the locus carries the edit; confirm the effect on expression" };
    }
    if (genotype === "NON_CODING_EDIT_WITH_WT") {
      return options?.targetGoal === "ANY_EDIT"
        ? { value: "RE_SEQUENCE", reason: "One copy is edited and one is not; confirm before expanding" }
        : { value: "DISCARD", reason: "An unedited copy of the locus remains, so expression is not abolished" };
    }

    // With a known copy number, act on the per-copy genotype rather than the diploid bands
    const byCopies = copyNumberGenotype(s, options?.copyNumber);
    if (byCopies?.mixed) {
      return { value: "DISCARD", reason: "More alleles than copies of the locus; the well is not a single clone" };
    }
    if (byCopies) {
      switch (byCopies.genotype) {
        case "BIALLELIC_FRAME_SHIFT_KO": return { value: "PICK_AND_EXPAND", reason: "Frameshift on every copy of the locus" };
        case "HETEROZYGOUS_KO_WT": return { value: "RE_SEQUENCE", reason: "Heterozygous edit requires secondary validation" };
        case "UNEDITED_WILD_TYPE": return { value: "DISCARD", reason: "Unedited wild-type clone" };
        case "IN_FRAME_EDIT_ONLY":
          return options?.targetGoal === "ANY_EDIT"
            ? { value: "PICK_AND_EXPAND", reason: "In-frame edit on every copy, matching target criteria" }
            : { value: "DISCARD", reason: "In-frame edit does not achieve targeted knockout phenotype" };
      }
    }

    if (genotype === "BASE_EDITED_HOMOZYGOUS") {
      if ((s.base_edit_bystander_max ?? 0) <= 0.20) return { value: "PICK_AND_EXPAND", reason: "Homozygous base edit without major bystanders" };
      return { value: "RE_SEQUENCE", reason: "Bystander edits present" };
    }
    
    if (genotype === "BASE_EDITED_HETEROZYGOUS" || genotype === "HDR_HETEROZYGOUS" || genotype === "PRIME_EDITED_HETEROZYGOUS") {
      if (options?.targetGoal === "ANY_EDIT") return { value: "PICK_AND_EXPAND", reason: "Heterozygous clone matching target criteria" };
      return { value: "RE_SEQUENCE", reason: "Heterozygous edit requires secondary validation" };
    }
    
    if (genotype === "HDR_HOMOZYGOUS") return { value: "PICK_AND_EXPAND", reason: "Confirmed homozygous HDR edit" };
    if (genotype === "HDR_WITH_INDEL") return { value: "RE_SEQUENCE", reason: "HDR with indel requires secondary validation" };
    if (genotype === "PRIME_EDITED_HOMOZYGOUS") return { value: "PICK_AND_EXPAND", reason: "Confirmed homozygous prime edit" };
    if (genotype === "PRIME_EDITED_WITH_INDEL") return { value: "RE_SEQUENCE", reason: "Prime edit with indel requires secondary validation" };
    
    if (genotype === "UNEDITED_WILD_TYPE") {
      if (s.editing_mode !== "KNOCKOUT" && s.editing_mode !== undefined) return { value: "DISCARD", reason: "Unedited wild-type clone" };
      if (isWildTypeMix(m)) return { value: "DISCARD", reason: "Unedited wild-type clone; does not harbor targeted genetic modification" };
    }
    
    if (genotype === "POLYCLONAL_MOSAIC") {
      const templated = s.editing_mode === "PRIME_EDITING" ? s.prime_edit_efficiency : s.editing_mode === "HDR" ? s.hdr_efficiency : null;
      if (s.editing_mode === "BASE_EDITING" || (templated ?? 0) >= 0.10) return { value: "DISCARD", reason: "Polyclonal mosaic population" };
    }

    if (m.frameshift_efficiency >= 0.85 && (s.deconvolution_r_squared ?? 1.0) >= QC_THRESHOLDS.R2_WARN) return { value: "PICK_AND_EXPAND", reason: "Confirmed high-confidence biallelic frameshift knockout" };

    if (m.total_indel_efficiency >= 0.15 && m.in_frame_efficiency / m.total_indel_efficiency >= 0.85) {
      if (options?.targetGoal === "ANY_EDIT") return { value: "PICK_AND_EXPAND", reason: "Confirmed in-frame edit clone matching target criteria" };
      return { value: "DISCARD", reason: "In-frame edit does not achieve targeted knockout phenotype" };
    }

    if (m.wt_efficiency >= 0.30 && m.wt_efficiency <= 0.70 && m.frameshift_efficiency >= 0.30) return { value: "RE_SEQUENCE", reason: "Heterozygous edit requires secondary validation" };

    return { value: "DISCARD", reason: "Polyclonal mosaic population" };
  });

  engine.registerConfidenceScorer((ctx, decisions) => {
    const s = ctx.input;
    const m = getMetrics(s);
    const noRef = s.deconvolution_r_squared === null;
    const r2 = s.deconvolution_r_squared ?? 1.0;

    const isHighConfidenceKO = m.frameshift_efficiency >= 0.85 && r2 >= 0.85;
    const isHighQualityWT = (m.total_indel_efficiency < 0.05 || m.wt_efficiency >= 0.90) && s.mean_phred_score >= 38.0;

    const phredLower = isHighConfidenceKO ? 15.0 : 18.0;
    const phredUpper = isHighConfidenceKO ? 28.0 : 32.0;
    const phredMeanNorm = Math.max(0, Math.min(1, (s.mean_phred_score - phredLower) / (phredUpper - phredLower)));
    const phredMinNorm = Math.max(0, Math.min(1, (s.min_phred_in_window - 10.0) / 12.0));
    const sPhred = phredMeanNorm * 0.7 + phredMinNorm * 0.3;

    const snrMin = isHighQualityWT || isHighConfidenceKO ? 8.0 : 10.0;
    const snrSpan = isHighQualityWT || isHighConfidenceKO ? 6.0 : 12.0;
    const sSnr = Math.max(0, Math.min(1, (s.signal_to_noise_ratio - snrMin) / snrSpan));

    const sSpacing = Math.max(0, Math.min(1, (4.5 - s.peak_spacing_stdev) / 2.5));

    const maxAcceptableSecondary = isHighConfidenceKO ? 0.55 : m.total_indel_efficiency > 0.10 ? 0.35 : 0.20;
    const sPurity = Math.max(0, Math.min(1, (maxAcceptableSecondary + 0.10 - s.uncalled_secondary_peaks_ratio) / 0.25));

    let sDeconv = 1.0;
    if (m.total_indel_efficiency >= 0.05 && !noRef) {
      sDeconv = Math.max(0, Math.min(1, (r2 - 0.50) / 0.35));
    }

    let rawP = 0;
    if (noRef) {
      rawP = (0.25/0.85) * sPhred + (0.25/0.85) * sSnr + (0.20/0.85) * sSpacing + (0.15/0.85) * sPurity;
    } else {
      rawP = 0.25 * sPhred + 0.25 * sSnr + 0.20 * sSpacing + 0.15 * sPurity + 0.15 * sDeconv;
    }

    if (decisions["qc_status"] === "FAIL_UNREADABLE") return Math.min(rawP, 0.55);
    if (decisions["qc_status"] === "WARN_MARGINAL_QUALITY") return Math.min(rawP, 0.82);
    return rawP;
  });

  return engine;
}

export class SangerQcEvaluator {
  private engine: ReturnType<typeof createSangerQcDecisionEngine>;
  private options: EvaluatorOptions;

  constructor(options?: EvaluatorOptions) {
    this.options = options ?? {};
    this.engine = createSangerQcDecisionEngine(this.options);
  }

  public evaluate(metricState: TraceMetricState): SangerQcDecision {
    const indelMetrics = parseIndelEfficiencies(metricState.predicted_indel_efficiencies);
    const result = this.engine.evaluate(metricState);

    const summary: MetricsSummary = {
      mean_phred_score: metricState.mean_phred_score,
      min_phred_in_window: metricState.min_phred_in_window,
      signal_to_noise_ratio: metricState.signal_to_noise_ratio,
      peak_spacing_stdev: metricState.peak_spacing_stdev,
      uncalled_secondary_peaks_ratio: metricState.uncalled_secondary_peaks_ratio,
      deconvolution_r_squared: metricState.deconvolution_r_squared,
      total_indel_efficiency: indelMetrics.total_indel_efficiency,
      frameshift_efficiency: indelMetrics.frameshift_efficiency,
      in_frame_efficiency: indelMetrics.in_frame_efficiency,
      wt_efficiency: indelMetrics.wt_efficiency,
    };

    return {
      sample_id: metricState.sample_id,
      qc_status: result.decisions.qc_status as QcStatus,
      failure_mode: result.decisions.failure_mode as FailureMode,
      genotype_classification: result.decisions.genotype_classification as GenotypeClassification,
      clone_action: result.decisions.clone_action as CloneAction,
      confidence_score: result.confidence_score,
      passes_gate: result.gate_passed,
      reasons: result.reasons,
      metrics_summary: summary,
      metric_checks: qcMetricChecks(metricState),
      timestamp: result.timestamp,
    };
  }
}

export function evaluateTraceMetrics(state: TraceMetricState, options?: EvaluatorOptions): SangerQcDecision {
  const evaluator = new SangerQcEvaluator(options);
  return evaluator.evaluate(state);
}

export function isTraceGatePassed(state: TraceMetricState, gateThreshold: number = 0.85): boolean {
  return evaluateTraceMetrics(state, { gateThreshold }).passes_gate;
}
