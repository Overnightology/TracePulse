/**
 * Rule engine deterministic checks around the per-sample quality gate.
 *
 * - PreFlightGate: experimental design checks before results are trusted
 * - AdaptiveDspController: decomposition settings to retry a poorly fitted read with
 * - CohortAnomalyGate: plate-level anomalies such as edited negative controls
 * - LlmSafetyVerifier: checks an LLM narrative against the facts it was given
 * - RescueProtocolCompiler: wet-lab steps for each failure mode
 * - StructureEvidenceGate: what the predicted structure says about the knockout alleles
 * - PairedReadConcordanceGate: whether a clone's forward and reverse reads tell the same story
 * - CellLineGate: what the cell line means for the edit: identity, copies of the locus, essentiality
 */

import { parseIndelEfficiencies, QC_THRESHOLDS, type SampleSource } from "./evaluator.js";
import type { EditingMode, FailureMode, SangerQcDecision, TraceMetricState } from "./schema.js";

export interface Issue {
  level: "error" | "warning" | "info";
  code: string;
  message: string;
}

// ------------------------------------------------------------------ 7.1

export interface DesignInput {
  mode: EditingMode;
  guide: string;            // protospacer as matched on the read (no PAM)
  pam: string;              // IUPAC PAM pattern, e.g. NGG
  guide_strand: "+" | "-";
  protospacer_start: number; // read coordinates, 0-based
  protospacer_end: number;
  cut_index: number;
  reference: string;        // reference read base calls
  /** HDR donor or prime-edit allele: the full read with the intended edit applied. */
  edited_sequence?: string | null;
  intended_edits?: { reference_index: number }[];
  base_editor?: { type: "CBE" | "ABE"; window_start: number; window_end: number } | null;
}

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A", N: "N" };
const revcomp = (s: string) => s.toUpperCase().split("").reverse().map((c) => COMPLEMENT[c] ?? "N").join("");
const IUPAC: Record<string, string> = { N: "ACGT", R: "AG", Y: "CT", S: "CG", W: "AT", K: "GT", M: "AC", B: "CGT", D: "AGT", H: "ACT", V: "ACG" };
const matchesPam = (seq: string, pam: string) =>
  seq.length === pam.length && [...pam.toUpperCase()].every((p, i) => (IUPAC[p] ?? p).includes(seq[i]));

/** True when the sequence still contains the protospacer followed by a matching PAM, on either strand. */
function stillTargetable(seq: string, guide: string, pam: string): boolean {
  for (const s of [seq.toUpperCase(), revcomp(seq)]) {
    let i = s.indexOf(guide);
    while (i !== -1) {
      if (matchesPam(s.slice(i + guide.length, i + guide.length + pam.length), pam)) return true;
      i = s.indexOf(guide, i + 1);
    }
  }
  return false;
}

export class PreFlightGate {
  validateDesign(d: DesignInput): Issue[] {
    const issues: Issue[] = [];
    const g = d.guide.toUpperCase();
    const gc = [...g].filter((c) => c === "G" || c === "C").length / g.length;
    if (gc < 0.25 || gc > 0.8) {
      issues.push({ level: "warning", code: "GUIDE_GC", message: `Guide GC content is ${Math.round(gc * 100)}%; 40–60% cuts most reliably` });
    }
    if (g.includes("TTTT")) {
      issues.push({ level: "warning", code: "GUIDE_POLY_T", message: "Guide contains TTTT, which terminates U6-driven transcription" });
    }

    if ((d.mode === "HDR" || d.mode === "PRIME_EDITING") && d.edited_sequence) {
      if (stillTargetable(d.edited_sequence, g, d.pam)) {
        const what = d.mode === "HDR" ? "donor" : "pegRNA";
        issues.push({
          level: "warning",
          code: "RECUT_RISK",
          message: `The ${what} edit leaves the protospacer and PAM intact, so edited alleles can be cut again; add a PAM or seed mutation`,
        });
      }
      const far = (d.intended_edits ?? []).map((e) => Math.abs(e.reference_index - d.cut_index)).filter((x) => x > 10);
      if (d.mode === "HDR" && far.length > 0) {
        issues.push({ level: "warning", code: "EDIT_FAR_FROM_CUT", message: `An intended edit is ${Math.max(...far)} bp from the cut; HDR efficiency drops beyond about 10 bp` });
      }
    }

    if (d.mode === "BASE_EDITING" && d.base_editor) {
      const { type, window_start: ws, window_end: we } = d.base_editor;
      // Protospacer-strand sequence, position 1 = PAM-distal
      const proto = d.guide_strand === "+"
        ? d.reference.slice(d.protospacer_start, d.protospacer_end).toUpperCase()
        : revcomp(d.reference.slice(d.protospacer_start, d.protospacer_end));
      const source = type === "CBE" ? "C" : "A";
      const inWindow = [...proto].map((b, i) => ({ b, pos: i + 1 })).filter((x) => x.pos >= ws && x.pos <= we && x.b === source);
      if (inWindow.length === 0) {
        issues.push({ level: "error", code: "NO_TARGET_BASE", message: `No ${source} in protospacer positions ${ws}–${we}; ${type} has nothing to edit` });
      } else if (inWindow.length > 1) {
        issues.push({
          level: "warning",
          code: "BYSTANDER_BASES",
          message: `${inWindow.length} ${source}s in the window (positions ${inWindow.map((x) => x.pos).join(", ")}); expect bystander edits`,
        });
      }
    }
    return issues;
  }
}

// ------------------------------------------------------------------ 7.2

export interface DspSettings {
  shift_range: [number, number];
  window_length: number;
}

export const DEFAULT_DSP_SETTINGS: DspSettings = { shift_range: [-15, 10], window_length: 60 };

export class AdaptiveDspController {
  /**
   * Settings for a second decomposition pass, or null when the first pass needs no retry.
   *
   * Retries only reads that fit poorly but are readable: widened indel range when the fit
   * leans on the largest deletion or insertion modelled, and a shorter window for
   * irregular peak spacing or noisy traces, where distant bases drift out of register.
   */
  tune(state: TraceMetricState, current: DspSettings = DEFAULT_DSP_SETTINGS): { settings: DspSettings; reason: string } | null {
    const r2 = state.deconvolution_r_squared;
    if (r2 === null || r2 >= QC_THRESHOLDS.R2_WARN) return null;
    if (state.signal_to_noise_ratio < QC_THRESHOLDS.SNR_FAIL || state.mean_phred_score < QC_THRESHOLDS.PHRED_MEAN_FAIL) return null;

    const [lo, hi] = current.shift_range;
    const effs = state.predicted_indel_efficiencies ?? {};
    const edgeWeight = (k: number) => effs[k > 0 ? `+${k}` : `${k}`] ?? 0;
    const reasons: string[] = [];
    let range: [number, number] = [lo, hi];
    let window = current.window_length;

    if (edgeWeight(lo) + edgeWeight(lo + 1) >= 0.05 || edgeWeight(hi) + edgeWeight(hi - 1) >= 0.05 || r2 < QC_THRESHOLDS.R2_FAIL) {
      range = [Math.max(-40, lo * 2), Math.min(20, hi * 2)];
      reasons.push(`indel range widened to ${range[0]}..+${range[1]}`);
    }
    if (state.peak_spacing_stdev > QC_THRESHOLDS.STDEV_WARN * 0.7 || state.signal_to_noise_ratio < QC_THRESHOLDS.SNR_WARN) {
      window = Math.max(30, Math.round(current.window_length * 0.6));
      reasons.push(`window shortened to ${window} bases`);
    }
    if (reasons.length === 0) return null;
    return { settings: { shift_range: range, window_length: window }, reason: `Fit R² ${r2.toFixed(2)}: ${reasons.join(", ")}` };
  }
}

// ------------------------------------------------------------------ 7.3

export interface CohortSample {
  sample_id: string;
  file_name: string;
  metric_state: TraceMetricState | null;
  qc: SangerQcDecision | null;
  error: boolean;
}

export const NEGATIVE_CONTROL_NAME = /(^|[^a-z])(ntc|neg|negative|mock|untreated|ctrl|control|wt)([^a-z]|$)/i;

export class CohortAnomalyGate {
  /** Plate-level anomalies; samples named like controls (NTC, neg, mock, WT…) are expected unedited. */
  validateBatch(samples: CohortSample[], mode: EditingMode = "KNOCKOUT", sampleSource: SampleSource = "CLONE"): Issue[] {
    const issues: Issue[] = [];
    if (samples.length === 0) return issues;

    const edited = (s: CohortSample): number | null => {
      const m = s.metric_state;
      if (!m) return null;
      if (mode === "BASE_EDITING") return m.base_edit_target_conversion ?? null;
      if (mode === "HDR") return (m.hdr_efficiency ?? 0) + parseIndelEfficiencies(m.predicted_indel_efficiencies).total_indel_efficiency;
      if (mode === "PRIME_EDITING") return (m.prime_edit_efficiency ?? 0) + parseIndelEfficiencies(m.predicted_indel_efficiencies).total_indel_efficiency;
      return parseIndelEfficiencies(m.predicted_indel_efficiencies).total_indel_efficiency;
    };

    for (const s of samples.filter((x) => NEGATIVE_CONTROL_NAME.test(x.file_name))) {
      const e = edited(s);
      if (e !== null && e > 0.1) {
        issues.push({
          level: "error",
          code: "CONTROL_EDITED",
          message: `${s.file_name} looks like a negative control but ${Math.round(e * 100)}% of its alleles are edited; check for contamination or a sample swap`,
        });
      }
    }

    if (samples.length >= 8) {
      const failed = samples.filter((s) => s.error || s.qc?.qc_status === "FAIL_UNREADABLE").length;
      if (failed / samples.length > 0.5) {
        issues.push({
          level: "error",
          code: "RUN_FAILURE",
          message: `${failed} of ${samples.length} reads failed; a run-wide cause (primer, template prep or the sequencing run) is more likely than bad clones`,
        });
      }
      const judged = samples.filter((s) => s.qc && s.qc.qc_status !== "FAIL_UNREADABLE");
      const mosaic = judged.filter((s) => s.qc!.genotype_classification === "POLYCLONAL_MOSAIC").length;
      // Mixed reads are what a pool of edited cells looks like; they only matter for clones
      if (sampleSource === "CLONE" && judged.length >= 8 && mosaic / judged.length > 0.6) {
        issues.push({
          level: "warning",
          code: "NOT_CLONAL",
          message: `${mosaic} of ${judged.length} samples are mixed populations, although they were marked as single-cell clones; they may not be single-cell derived`,
        });
      }
    }
    return issues;
  }
}

// ------------------------------------------------------------------ 7.4

export interface GroundingResult {
  safe: boolean;
  issues: string[];
}

function collectFacts(value: unknown, numbers: number[], strings: Set<string>): void {
  if (typeof value === "number" && Number.isFinite(value)) numbers.push(value);
  else if (typeof value === "string") {
    strings.add(value.toUpperCase());
    for (const m of value.matchAll(/-?\d+(?:\.\d+)?/g)) numbers.push(Number(m[0]));
  } else if (Array.isArray(value)) value.forEach((v) => collectFacts(v, numbers, strings));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectFacts(v, numbers, strings));
}

const ENUM_TOKEN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const POSITION = /\b(?:residue|amino acid|aa|codon|position|exon|c\.|cDNA)\s*(-?\d+)/gi;
const UNMEASURED = /\boff[- ]target\b|\btranslocation|\bchromothripsis|\bphas(?:e|ing) of (?:the )?alleles/i;

export class LlmSafetyVerifier {
  /**
   * Checks a narrative against the facts payload it was written from: every percentage and
   * position it cites must be in the payload, every enum-like call (PICK_AND_EXPAND,
   * NMD_TRIGGERED…) must be one of the payload's values, and it must not make claims about
   * things Sanger decomposition cannot measure unless it says they were not measured.
   */
  verifyOutput(facts: Record<string, unknown>, text: string): GroundingResult {
    const issues: string[] = [];
    if (text.trim().length < 40) issues.push("The narrative is empty or too short");

    const numbers: number[] = [];
    const strings = new Set<string>();
    collectFacts(facts, numbers, strings);
    const percents = numbers.flatMap((n) => (Math.abs(n) <= 1 ? [n * 100, n] : [n]));

    for (const m of text.matchAll(/(-?\d+(?:\.\d+)?)\s?%/g)) {
      const v = Number(m[1]);
      if (!percents.some((p) => Math.abs(p - v) <= 0.6)) issues.push(`${m[0]} is not in the assessment`);
    }
    for (const m of text.matchAll(POSITION)) {
      const v = Number(m[1]);
      if (!numbers.some((n) => n === v)) issues.push(`"${m[0]}" cites a position that is not in the assessment`);
    }
    for (const m of text.matchAll(ENUM_TOKEN)) {
      if (![...strings].some((s) => s === m[0] || s.includes(m[0]))) issues.push(`${m[0]} is not a call in the assessment`);
    }
    for (const line of text.split(/\n|(?<=\.)\s/)) {
      if (UNMEASURED.test(line) && !/not (?:been )?(?:measured|assessed|detectable|visible|resolved)|cannot|can't|does not|outside/i.test(line)) {
        issues.push(`Claims something Sanger data cannot show: "${line.trim().slice(0, 80)}"`);
      }
    }
    return { safe: issues.length === 0, issues: [...new Set(issues)] };
  }
}

// ------------------------------------------------------------------ 7.5

export interface RescueProtocol {
  failure_mode: FailureMode;
  title: string;
  steps: string[];
  redesign_primers: boolean; // whether new primers are part of the fix
}

const PROTOCOLS: Record<Exclude<FailureMode, "NONE">, Omit<RescueProtocol, "failure_mode">> = {
  LOW_TEMPLATE_CONCENTRATION: {
    title: "Weak signal from too little template",
    steps: [
      "Quantify the PCR product; submit 10–40 ng of a 300–700 bp amplicon (or follow your provider's ng/µl table).",
      "Check the PCR on a gel; if the band is faint, add 2–5 cycles or 50–100 ng genomic DNA input.",
      "Clean up the product (column or ExoSAP) so leftover primers and dNTPs do not consume the sequencing reaction.",
    ],
    redesign_primers: false,
  },
  EARLY_DYE_BLOB: {
    title: "Unincorporated dye near the start of the read",
    steps: [
      "Ask the provider for an extra dye-terminator cleanup, or re-purify the sequencing reaction.",
      "Move the sequencing primer further from the cut (80+ bp) so dye blobs at 60–90 bases do not cover the edit site.",
    ],
    redesign_primers: true,
  },
  SECONDARY_STRUCTURE_HAIRPIN: {
    title: "Secondary structure stops the polymerase",
    steps: [
      "Request the provider's GC-rich / difficult-template chemistry, or add 5% DMSO or 1 M betaine to the reaction.",
      "Sequence from the other strand with a reverse primer; structure often affects one direction only.",
    ],
    redesign_primers: true,
  },
  POLYCLONAL_CONTAMINATION: {
    title: "Mixed or contaminated well",
    steps: [
      "Re-plate the clone by limiting dilution or single-cell sorting and re-screen daughter clones.",
      "Sequence the parental population alongside to tell mosaic editing apart from contamination.",
      "If the mixture is two alleles of one clone, confirm by TA cloning or amplicon NGS before calling it heterozygous.",
    ],
    redesign_primers: false,
  },
  PRIMER_DIMER_SLIPPAGE: {
    title: "Primer dimers or polymerase slippage",
    steps: [
      "Gel-purify the PCR band to remove primer dimers before sequencing.",
      "If a homopolymer or repeat causes slippage, sequence from the opposite strand.",
      "Redesign primers with a higher Tm and low 3' complementarity (see rescue primers).",
    ],
    redesign_primers: true,
  },
};

export class RescueProtocolCompiler {
  /** Steps for a failed or marginal read; null when the read passed. */
  compileProtocol(decision: Pick<SangerQcDecision, "failure_mode" | "qc_status">): RescueProtocol | null {
    if (decision.failure_mode === "NONE") return null;
    return { failure_mode: decision.failure_mode, ...PROTOCOLS[decision.failure_mode] };
  }
}

// ------------------------------------------------------------------ 7.6

export interface StructureAllele {
  shift: number;
  label: string;              // e.g. "-1"
  frequency: number;          // fraction of reads
  frameshift: boolean;
  cut_residue: number;
  ptc_residue: number | null;
  nmd_status: string;         // NMD_TRIGGERED | NMD_ESCAPE | NO_PTC_IN_FRAME
}

export interface StructureEvidence {
  cut_residue_plddt: number | null;
  /** Share of confidently folded residues (pLDDT > 70) before the top frameshift allele's stop. */
  folded_core_retained: number | null;
  notes: Issue[];
}

const CONFIDENT = 70;
const DISORDERED = 50;
const MIN_ALLELE = 0.1;

/**
 * Reads the wild-type model's per-residue confidence (pLDDT) against the edited alleles.
 * Low confidence at the cut suggests a disordered region, where indels matter less; a
 * truncated protein that escapes NMD and keeps most of the folded core may keep function.
 */
export class StructureEvidenceGate {
  assess(plddt: number[], alleles: StructureAllele[]): StructureEvidence {
    const notes: Issue[] = [];
    const at = (residue: number) => plddt[residue - 1] ?? null;
    const edited = alleles.filter((a) => a.shift !== 0 && a.frequency >= MIN_ALLELE).sort((a, b) => b.frequency - a.frequency);
    const cut = edited[0]?.cut_residue ?? alleles[0]?.cut_residue ?? null;
    const cutScore = cut !== null ? at(cut) : null;
    if (plddt.length === 0 || cut === null || cutScore === null) return { cut_residue_plddt: null, folded_core_retained: null, notes };

    if (cutScore < DISORDERED) {
      notes.push({
        level: "warning",
        code: "CUT_IN_DISORDER",
        message: `The cut lands where the model predicts disorder (pLDDT ${cutScore.toFixed(0)} at residue ${cut}); indels here disturb the fold less than in a structured region`,
      });
    }

    const confident = plddt.filter((v) => v > CONFIDENT).length;
    let retained: number | null = null;
    const shift = edited.find((a) => a.frameshift && a.ptc_residue !== null);
    if (shift && confident > 0) {
      retained = plddt.slice(0, shift.ptc_residue! - 1).filter((v) => v > CONFIDENT).length / confident;
      const pctText = `${Math.round(retained * 100)}%`;
      if (shift.nmd_status === "NMD_ESCAPE" && retained >= 0.5) {
        notes.push({
          level: "warning",
          code: "FOLDED_CORE_RETAINED",
          message: `The ${shift.label} allele escapes NMD and its truncated protein keeps ${pctText} of the confidently folded residues (stop at residue ${shift.ptc_residue}); it may keep partial function, so confirm loss of protein`,
        });
      } else if (retained < 0.2) {
        notes.push({
          level: "info",
          code: "FOLDED_CORE_LOST",
          message: `The ${shift.label} allele stops at residue ${shift.ptc_residue}, before ${100 - Math.round(retained * 100)}% of the confidently folded residues`,
        });
      }
    }

    const inFrame = edited.find((a) => !a.frameshift);
    if (inFrame && cutScore > 90) {
      notes.push({
        level: "info",
        code: "IN_FRAME_CORE_CHANGE",
        message: `The in-frame ${inFrame.label} allele changes a confidently folded region (pLDDT ${cutScore.toFixed(0)} at residue ${cut}), which can destabilise the protein`,
      });
    }
    return { cut_residue_plddt: cutScore, folded_core_retained: retained === null ? null : Math.round(retained * 1000) / 1000, notes };
  }
}

// ------------------------------------------------------------------ 7.7

export interface ReadFit {
  r_squared: number | null;
  indel_efficiencies: Record<string, number>;
}

export interface PairedReadConcordance {
  /** null when either read fits too poorly to compare. */
  agree: boolean | null;
  forward: { r_squared: number | null; frameshift: number; edited: number };
  reverse: { r_squared: number | null; frameshift: number; edited: number };
  issues: Issue[];
}

const ALLELE_TOLERANCE = 0.2;

const fmtAllele = (k: string) => (Number(k) === 0 ? "unedited" : `${Number(k) > 0 ? "+" : ""}${Number(k)}`);
const pct100 = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Compares the separate fits of a clone's forward and reverse reads. Both read the same
 * alleles, so an allele that differs by more than 20 points between them means one read
 * is misleading (a primer-site SNP, a large deletion one primer misses, or a poor trace).
 */
export class PairedReadConcordanceGate {
  compare(forward: ReadFit, reverse: ReadFit): PairedReadConcordance {
    const summary = (f: ReadFit) => {
      const m = parseIndelEfficiencies(f.indel_efficiencies);
      return { r_squared: f.r_squared, frameshift: m.frameshift_efficiency, edited: m.total_indel_efficiency };
    };
    const out = { forward: summary(forward), reverse: summary(reverse) };
    const poor = [forward, reverse].some((f) => f.r_squared === null || f.r_squared < QC_THRESHOLDS.R2_FAIL);
    if (poor) {
      return {
        ...out,
        agree: null,
        issues: [{ level: "info", code: "PAIRED_FIT_POOR", message: "One of the paired reads fits too poorly to check that the two reads agree" }],
      };
    }

    const scale = (e: Record<string, number>) => {
      const total = Object.values(e).reduce((a, b) => a + Math.max(0, b), 0) || 1;
      return (k: string) => Math.max(0, e[k] ?? 0) / total;
    };
    const fwd = scale(forward.indel_efficiencies);
    const rev = scale(reverse.indel_efficiencies);
    const keys = [...new Set([...Object.keys(forward.indel_efficiencies), ...Object.keys(reverse.indel_efficiencies)])];
    const worst = keys
      .map((k) => ({ k, f: fwd(k), r: rev(k), d: Math.abs(fwd(k) - rev(k)) }))
      .sort((a, b) => b.d - a.d)[0];
    const frameshiftGap = Math.abs(out.forward.frameshift - out.reverse.frameshift);

    if ((worst && worst.d > ALLELE_TOLERANCE) || frameshiftGap > ALLELE_TOLERANCE) {
      const what = worst && worst.d > ALLELE_TOLERANCE
        ? `the ${fmtAllele(worst.k)} allele (${pct100(worst.f)} forward, ${pct100(worst.r)} reverse)`
        : `frameshift alleles (${pct100(out.forward.frameshift)} forward, ${pct100(out.reverse.frameshift)} reverse)`;
      return {
        ...out,
        agree: false,
        issues: [{ level: "warning", code: "PAIRED_DISCORDANT", message: `The forward and reverse reads disagree on ${what}; re-sequence before expanding this clone` }],
      };
    }
    return {
      ...out,
      agree: true,
      issues: [{
        level: "info",
        code: "PAIRED_CONCORDANT",
        message: `The forward and reverse reads agree (frameshift ${pct100(out.forward.frameshift)} forward, ${pct100(out.reverse.frameshift)} reverse)`,
      }],
    };
  }
}

// ------------------------------------------------------------------ 7.8

export interface CellLineEvidence {
  query: string;                 // what the user typed
  name: string | null;           // Cellosaurus name; null when not found
  lookup_failed?: boolean;       // Cellosaurus could not be reached
  problematic: string | null;    // Cellosaurus "Problematic cell line" note
  depmap: "not_installed" | "not_profiled" | "profiled" | "not_applicable"; // not_applicable: a non-human target
  gene: string | null;
  gene_effect: number | null;    // Chronos: 0 no effect, -1 typical of essential genes
  common_essential: boolean | null;
  locus_copies: number | null;   // absolute copies at the cut
  loh: boolean | null;
  /** Share of the line's genome without heterozygosity in DepMap's profile. */
  genome_loh_fraction: number | null;
  copies_source: "DepMap" | "user" | null;
}

const DEPENDENCY = -0.5;
/**
 * Above this genome-wide LOH share the absolute copy-number fit is not trusted: near-haploid
 * lines such as HAP1 come out as whole-genome triploid LOH. Only a handful of DepMap lines exceed it.
 */
const UNRELIABLE_LOH = 0.6;
/** Above this many copies, Sanger allele fractions cannot resolve individual copies. */
const MAX_COUNTABLE_COPIES = 6;
const NOT_DEPENDENCY = -0.3;

export class CellLineGate {
  /** The copy number TracePulse should use for genotypes: whole copies, or null to assume 2. */
  static copiesForGenotype(e: Pick<CellLineEvidence, "locus_copies" | "copies_source" | "genome_loh_fraction">): number | null {
    if (e.locus_copies === null || e.locus_copies < 1) return null;
    if (e.copies_source === "DepMap" && CellLineGate.unreliable(e)) return null;
    const copies = Math.round(e.locus_copies);
    return copies > MAX_COUNTABLE_COPIES ? null : copies;
  }

  /** Whether DepMap's absolute copy-number fit of the line is too poor to trust. */
  static unreliable(e: Pick<CellLineEvidence, "genome_loh_fraction">): boolean {
    return (e.genome_loh_fraction ?? 0) > UNRELIABLE_LOH;
  }

  check(e: CellLineEvidence): Issue[] {
    const issues: Issue[] = [];
    const line = e.name ?? e.query;
    if (e.lookup_failed) {
      issues.push({ level: "warning", code: "CELL_LINE_UNCHECKED", message: `Cellosaurus could not be reached, so "${e.query}" was not checked` });
    } else if (!e.name) {
      issues.push({ level: "warning", code: "UNKNOWN_CELL_LINE", message: `"${e.query}" was not found in Cellosaurus; check the cell line name` });
    }
    if (e.problematic) {
      // "Contaminated. Shown to be a HeLa derivative (PubMed=…)." -> the first two sentences, no citations
      const note = e.problematic.replace(/\s*\((?:PubMed|DOI|CelloPub)[^)]*\)/g, "").split(/(?<=\.)\s/).slice(0, 2).join(" ");
      issues.push({ level: "warning", code: "PROBLEMATIC_CELL_LINE", message: `Cellosaurus flags ${line} as problematic: ${note}` });
    }

    if (e.copies_source === "user" && e.locus_copies !== null) {
      issues.push({ level: "info", code: "LOCUS_COPIES", message: `Using ${e.locus_copies} copies of the locus, as set on the form` });
    } else if (e.depmap === "not_applicable") {
      issues.push({ level: "info", code: "DEPMAP_HUMAN_ONLY", message: "DepMap profiles human cell lines only, so copy number and essentiality are unknown for this target; TracePulse assumes 2 copies of the locus unless you set them" });
    } else if (e.depmap === "not_installed") {
      if (e.name) issues.push({ level: "info", code: "DEPMAP_NOT_INSTALLED", message: "DepMap data is not installed, so copy number and essentiality are unknown; TracePulse assumes 2 copies" });
    } else if (e.depmap === "not_profiled") {
      if (e.name) issues.push({ level: "info", code: "NOT_IN_DEPMAP", message: `${line} is not profiled by DepMap; TracePulse assumes 2 copies of the locus unless you set them` });
    } else if (e.locus_copies !== null) {
      const copies = Math.round(e.locus_copies);
      if (CellLineGate.unreliable(e)) {
        issues.push({
          level: "warning",
          code: "UNRELIABLE_COPY_NUMBER",
          message: `DepMap's copy-number profile of ${line} is not reliable (${Math.round((e.genome_loh_fraction ?? 0) * 100)}% of the genome without heterozygosity, typical of near-haploid lines); TracePulse assumes 2 copies, so set the copies of the locus on the form`,
        });
      } else if (copies > MAX_COUNTABLE_COPIES) {
        issues.push({
          level: "warning",
          code: "AMPLIFIED_LOCUS",
          message: `The cut site is amplified in ${line} (${copies} copies, DepMap); Sanger allele fractions cannot resolve that many copies, so confirm knockouts at the protein level`,
        });
      } else if (copies === 0) {
        issues.push({ level: "error", code: "LOCUS_DELETED", message: `DepMap finds no copies of the target locus in ${line}; there is nothing to edit` });
      } else if (copies !== 2 || e.loh) {
        const loh = e.loh ? " with loss of heterozygosity" : "";
        issues.push({
          level: "info",
          code: "LOCUS_COPIES",
          message: `The cut site has ${copies} ${copies === 1 ? "copy" : "copies"} in ${line} (DepMap)${loh}; TracePulse expects up to ${copies} ${copies === 1 ? "allele" : "alleles"} per clone`,
        });
      }
    }

    if (e.depmap === "profiled" && e.gene && e.locus_copies === null && e.copies_source === null) {
      issues.push({ level: "info", code: "NO_COPY_NUMBER", message: `DepMap has no copy number at the cut site in ${line}, which can mean a breakpoint; TracePulse assumes 2 copies` });
    }

    if (e.gene && e.common_essential) {
      issues.push({
        level: "warning",
        code: "COMMON_ESSENTIAL",
        message: `${e.gene} is essential in nearly all DepMap cell lines; clones with every copy knocked out are unlikely to survive`,
      });
    } else if (e.gene && e.gene_effect !== null) {
      const score = e.gene_effect.toFixed(2).replace("-", "−");
      if (e.gene_effect <= DEPENDENCY) {
        issues.push({
          level: "warning",
          code: "LINE_DEPENDENCY",
          message: `${e.gene} is a dependency in ${line} (DepMap gene effect ${score}; −1 is typical of essential genes); expect few complete knockout clones`,
        });
      } else if (e.gene_effect > NOT_DEPENDENCY) {
        issues.push({ level: "info", code: "NOT_A_DEPENDENCY", message: `${e.gene} is not a dependency in ${line} (DepMap gene effect ${score})` });
      }
    }
    return issues;
  }
}

// ------------------------------------------------------------------ transcript coverage

export type CutPlacement = "coding" | "untranslated_exon" | "intronic" | "outside";

export interface TranscriptHitInput {
  transcript_id: string;
  name: string | null;
  biotype: string;
  is_canonical: boolean;
  placement: CutPlacement;
}

/** Where the cut falls in each transcript of the gene, as the annotation package reports it. */
export interface CutCoverageInput {
  gene_symbol: string;
  chromosome: string;
  cut_position: number;
  coding_transcripts: TranscriptHitInput[];
  other_transcripts: TranscriptHitInput[];
  coding_total: number;
  coding_hit: number;
}

const label = (t: TranscriptHitInput): string => (t.name ? `${t.transcript_id} (${t.name})` : t.transcript_id);

/**
 * How many of the gene's transcripts the cut actually reaches.
 *
 * A guide that disrupts the coding sequence of one transcript may sit in an intron, a
 * UTR or outside another, and a knockout screened on the canonical transcript alone can
 * leave an isoform intact. Returns null when the gene has no protein-coding transcript
 * to reason about.
 */
export function transcriptCoverageNote(coverage: CutCoverageInput): Issue | null {
  const { coding_transcripts: coding, coding_total: total, coding_hit: reached } = coverage;
  if (total === 0) return null;

  const missed = coding.filter((t) => t.placement !== "coding");
  const others = coverage.other_transcripts.filter((t) => t.placement !== "outside");
  const otherNote =
    others.length === 0
      ? ""
      : ` It also falls inside ${others.length === 1 ? "one other transcript" : `${others.length} other transcripts`}` +
        ` (${others.map((t) => t.biotype).filter((b, i, a) => a.indexOf(b) === i).join(", ")}).`;

  if (reached === total) {
    const message =
      total === 1
        ? `The cut is in the coding sequence of ${label(coding[0])}, the only transcript of ${coverage.gene_symbol}.`
        : `The cut is in the coding sequence of all ${total} transcripts of ${coverage.gene_symbol}.`;
    return { level: "info", code: "TRANSCRIPTS_ALL", message: message + otherNote };
  }

  if (reached === 0) {
    const where = coding
      .map((t) => t.placement)
      .filter((p, i, a) => a.indexOf(p) === i)
      .map((p) => p.replace("_", " "))
      .join(", ");
    return {
      level: "info",
      code: "TRANSCRIPTS_NONE_CODING",
      message:
        `The cut is outside the coding sequence of every transcript of ${coverage.gene_symbol} (${where}), ` +
        `so an indel there is not read in frames.` + otherNote,
    };
  }

  return {
    level: "warning",
    code: "TRANSCRIPTS_PARTIAL",
    message:
      `The cut is in the coding sequence of ${reached} of ${total} transcripts of ${coverage.gene_symbol}. ` +
      `Not reached: ${missed.map((t) => `${label(t)}, ${t.placement.replace("_", " ")}`).join("; ")}. ` +
      `A clone with a frameshift here may still express those.` + otherNote,
  };
}
