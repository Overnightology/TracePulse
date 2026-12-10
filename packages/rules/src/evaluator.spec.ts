import { describe, expect, it } from "vitest";
import {
  copyNumberGenotype,
  evaluateTraceMetrics,
  isTraceGatePassed,
  parseIndelEfficiencies,
  SangerQcEvaluator,
  SangerQcRubric,
  TraceMetricState,
} from "./index.js";

describe("Sanger QC rubric and gate decision", () => {
  describe("Rubric Specification", () => {
    it("should export SangerQcRubric with all 4 required choice dimensions", () => {
      expect(SangerQcRubric).toBeDefined();
      expect(SangerQcRubric.qc_status.options).toEqual([
        "PASS",
        "WARN_MARGINAL_QUALITY",
        "FAIL_UNREADABLE",
      ]);
      expect(SangerQcRubric.failure_mode.options).toEqual([
        "NONE",
        "EARLY_DYE_BLOB",
        "SECONDARY_STRUCTURE_HAIRPIN",
        "POLYCLONAL_CONTAMINATION",
        "PRIMER_DIMER_SLIPPAGE",
        "LOW_TEMPLATE_CONCENTRATION",
      ]);
      expect(SangerQcRubric.genotype_classification.options).toEqual([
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
        "NOT_CALLED",
      ]);
      expect(SangerQcRubric.clone_action.options).toEqual([
        "PICK_AND_EXPAND",
        "RE_SEQUENCE",
        "DISCARD",
        "NOT_APPLICABLE",
      ]);
    });
  });

  describe("Indel Parsing and Normalization", () => {
    it("should handle fraction-based efficiencies", () => {
      const parsed = parseIndelEfficiencies({
        "0": 0.1,
        "-1": 0.5,
        "+2": 0.4,
      });
      expect(parsed.wt_efficiency).toBeCloseTo(0.1, 3);
      expect(parsed.frameshift_efficiency).toBeCloseTo(0.9, 3);
      expect(parsed.in_frame_efficiency).toBeCloseTo(0.0, 3);
      expect(parsed.total_indel_efficiency).toBeCloseTo(0.9, 3);
    });

    it("should auto-detect and normalize percentage-based efficiencies (0-100)", () => {
      const parsed = parseIndelEfficiencies({
        "0": 5.0,
        "-1": 55.0,
        "+2": 40.0,
      });
      expect(parsed.wt_efficiency).toBeCloseTo(0.05, 3);
      expect(parsed.frameshift_efficiency).toBeCloseTo(0.95, 3);
      expect(parsed.in_frame_efficiency).toBeCloseTo(0.0, 3);
      expect(parsed.total_indel_efficiency).toBeCloseTo(0.95, 3);
    });

    it("should distinguish in-frame (+3, -6) from frameshift indels (+1, -2, -4)", () => {
      const parsed = parseIndelEfficiencies({
        "0": 0.1,
        "-3": 0.6,
        "+6": 0.3,
      });
      expect(parsed.in_frame_efficiency).toBeCloseTo(0.9, 3);
      expect(parsed.frameshift_efficiency).toBeCloseTo(0.0, 3);
    });

    it("should handle empty indel map as pure wild type", () => {
      const parsed = parseIndelEfficiencies({});
      expect(parsed.wt_efficiency).toBe(1.0);
      expect(parsed.total_indel_efficiency).toBe(0.0);
    });
  });

  describe("Scenario 1: Unedited Wild-Type Control", () => {
    const wtState: TraceMetricState = {
      sample_id: "M1_01_WT_control",
      mean_phred_score: 38.5,
      min_phred_in_window: 29.0,
      signal_to_noise_ratio: 35.0,
      peak_spacing_stdev: 1.15,
      uncalled_secondary_peaks_ratio: 0.05,
      deconvolution_r_squared: 0.98,
      predicted_indel_efficiencies: {
        "0": 0.99,
        "+1": 0.01,
      },
    };

    it("should evaluate clean WT trace as PASS, NONE, UNEDITED_WILD_TYPE, DISCARD, Gate=PASSED", () => {
      const result = evaluateTraceMetrics(wtState);

      expect(result.sample_id).toBe("M1_01_WT_control");
      expect(result.qc_status).toBe("PASS");
      expect(result.failure_mode).toBe("NONE");
      expect(result.genotype_classification).toBe("UNEDITED_WILD_TYPE");
      expect(result.clone_action).toBe("DISCARD");
      expect(result.confidence_score).toBeGreaterThanOrEqual(0.85);
      expect(result.passes_gate).toBe(true);
      expect(isTraceGatePassed(wtState)).toBe(true);
    });
  });

  describe("Scenario 2: High-Quality Frameshift Knockout Clone", () => {
    const koState: TraceMetricState = {
      sample_id: "EDITED_CLONE_A02",
      mean_phred_score: 34.8,
      min_phred_in_window: 23.5,
      signal_to_noise_ratio: 28.5,
      peak_spacing_stdev: 1.45,
      uncalled_secondary_peaks_ratio: 0.15,
      deconvolution_r_squared: 0.94,
      predicted_indel_efficiencies: {
        "-1": 0.52,
        "+2": 0.44,
        "0": 0.04,
      },
    };

    it("should evaluate biallelic KO as PASS, NONE, BIALLELIC_FRAME_SHIFT_KO, PICK_AND_EXPAND, Gate=PASSED", () => {
      const result = evaluateTraceMetrics(koState);

      expect(result.sample_id).toBe("EDITED_CLONE_A02");
      expect(result.qc_status).toBe("PASS");
      expect(result.failure_mode).toBe("NONE");
      expect(result.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
      expect(result.clone_action).toBe("PICK_AND_EXPAND");
      expect(result.confidence_score).toBeGreaterThanOrEqual(0.85);
      expect(result.passes_gate).toBe(true);
    });
  });

  describe("Scenario 3: Heterozygous KO / WT Clone", () => {
    const hetState: TraceMetricState = {
      sample_id: "HET_CLONE_C05",
      mean_phred_score: 33.0,
      min_phred_in_window: 22.0,
      signal_to_noise_ratio: 25.0,
      peak_spacing_stdev: 1.6,
      uncalled_secondary_peaks_ratio: 0.20,
      deconvolution_r_squared: 0.88,
      predicted_indel_efficiencies: {
        "0": 0.51,
        "-1": 0.49,
      },
    };

    it("should evaluate balanced heterozygous edit as HETEROZYGOUS_KO_WT and RE_SEQUENCE", () => {
      const result = evaluateTraceMetrics(hetState);

      expect(result.qc_status).toBe("PASS");
      expect(result.failure_mode).toBe("NONE");
      expect(result.genotype_classification).toBe("HETEROZYGOUS_KO_WT");
      expect(result.clone_action).toBe("RE_SEQUENCE");
      expect(result.passes_gate).toBe(true);
    });
  });

  describe("Scenario 4: In-Frame Edit Only", () => {
    const inFrameState: TraceMetricState = {
      sample_id: "INFRAME_CLONE_D08",
      mean_phred_score: 35.0,
      min_phred_in_window: 24.0,
      signal_to_noise_ratio: 27.0,
      peak_spacing_stdev: 1.4,
      uncalled_secondary_peaks_ratio: 0.12,
      deconvolution_r_squared: 0.91,
      predicted_indel_efficiencies: {
        "-3": 0.70,
        "+6": 0.25,
        "0": 0.05,
      },
    };

    it("should evaluate in-frame mutation as IN_FRAME_EDIT_ONLY and DISCARD for KO screens", () => {
      const result = evaluateTraceMetrics(inFrameState);

      expect(result.qc_status).toBe("PASS");
      expect(result.failure_mode).toBe("NONE");
      expect(result.genotype_classification).toBe("IN_FRAME_EDIT_ONLY");
      expect(result.clone_action).toBe("DISCARD");
      expect(result.passes_gate).toBe(true);
    });

    it("should allow PICK_AND_EXPAND for in-frame edits when targetGoal is ANY_EDIT", () => {
      const result = evaluateTraceMetrics(inFrameState, { targetGoal: "ANY_EDIT" });
      expect(result.clone_action).toBe("PICK_AND_EXPAND");
    });
  });

  describe("Scenario 5: Polyclonal Mosaic Clone", () => {
    const mosaicState: TraceMetricState = {
      sample_id: "MOSAIC_CLONE_F03",
      mean_phred_score: 31.0,
      min_phred_in_window: 21.0,
      signal_to_noise_ratio: 22.0,
      peak_spacing_stdev: 2.1,
      uncalled_secondary_peaks_ratio: 0.22,
      deconvolution_r_squared: 0.76,
      predicted_indel_efficiencies: {
        "0": 0.25,
        "-1": 0.25,
        "+2": 0.25,
        "-3": 0.25,
      },
    };

    it("should classify mixture as POLYCLONAL_MOSAIC and DISCARD", () => {
      const result = evaluateTraceMetrics(mosaicState);

      expect(result.qc_status).toBe("PASS");
      expect(result.genotype_classification).toBe("POLYCLONAL_MOSAIC");
      expect(result.clone_action).toBe("DISCARD");
    });
  });

  describe("Scenario 6: Wet-lab failure modes and the gate", () => {
    it("should diagnose LOW_TEMPLATE_CONCENTRATION on low SNR and low Phred, and block the assessment", () => {
      const lowTemplateState: TraceMetricState = {
        sample_id: "LOW_TEMPLATE_A01",
        mean_phred_score: 16.5,
        min_phred_in_window: 8.0,
        signal_to_noise_ratio: 6.5,
        peak_spacing_stdev: 2.2,
        uncalled_secondary_peaks_ratio: 0.22,
        deconvolution_r_squared: 0.35,
        predicted_indel_efficiencies: { "0": 0.9, "+1": 0.1 },
      };

      const result = evaluateTraceMetrics(lowTemplateState);

      expect(result.qc_status).toBe("FAIL_UNREADABLE");
      expect(result.failure_mode).toBe("LOW_TEMPLATE_CONCENTRATION");
      // Too little template says nothing about the clone, so the read is repeated
      expect(result.clone_action).toBe("RE_SEQUENCE");
      expect(result.genotype_classification).toBe("NOT_CALLED");
      expect(result.confidence_score).toBeLessThan(0.85);
      expect(result.passes_gate).toBe(false);
      expect(isTraceGatePassed(lowTemplateState)).toBe(false);
    });

    it("should diagnose PRIMER_DIMER_SLIPPAGE on high peak spacing stdev > 5.0", () => {
      const slippageState: TraceMetricState = {
        sample_id: "SLIPPAGE_B07",
        mean_phred_score: 24.0,
        min_phred_in_window: 14.0,
        signal_to_noise_ratio: 18.0,
        peak_spacing_stdev: 5.6,
        uncalled_secondary_peaks_ratio: 0.28,
        deconvolution_r_squared: 0.45,
        predicted_indel_efficiencies: { "0": 0.8, "+1": 0.2 },
      };

      const result = evaluateTraceMetrics(slippageState);

      expect(result.qc_status).toBe("FAIL_UNREADABLE");
      expect(result.failure_mode).toBe("PRIMER_DIMER_SLIPPAGE");
      expect(result.passes_gate).toBe(false);
    });

    it("should diagnose SECONDARY_STRUCTURE_HAIRPIN on localized window Phred cliff", () => {
      const hairpinState: TraceMetricState = {
        sample_id: "HAIRPIN_G04",
        mean_phred_score: 32.0,
        min_phred_in_window: 12.0,
        signal_to_noise_ratio: 24.0,
        peak_spacing_stdev: 2.1,
        uncalled_secondary_peaks_ratio: 0.18,
        deconvolution_r_squared: 0.82,
        predicted_indel_efficiencies: { "0": 0.95, "+1": 0.05 },
      };

      const result = evaluateTraceMetrics(hairpinState);

      expect(result.failure_mode).toBe("SECONDARY_STRUCTURE_HAIRPIN");
      expect(result.qc_status).toBe("WARN_MARGINAL_QUALITY");
      expect(result.clone_action).toBe("RE_SEQUENCE");
      expect(result.passes_gate).toBe(false);
    });

    it("should diagnose POLYCLONAL_CONTAMINATION on high secondary peak ratio", () => {
      const polyState: TraceMetricState = {
        sample_id: "POLYCLONAL_H11",
        mean_phred_score: 28.0,
        min_phred_in_window: 18.0,
        signal_to_noise_ratio: 21.0,
        peak_spacing_stdev: 2.4,
        uncalled_secondary_peaks_ratio: 0.42,
        deconvolution_r_squared: 0.55,
        predicted_indel_efficiencies: { "-1": 0.4, "+2": 0.3, "0": 0.3 },
      };

      const result = evaluateTraceMetrics(polyState);

      expect(result.failure_mode).toBe("POLYCLONAL_CONTAMINATION");
      expect(result.qc_status).toBe("WARN_MARGINAL_QUALITY");
      expect(result.clone_action).toBe("RE_SEQUENCE");
      expect(result.passes_gate).toBe(false);
    });

    it("should diagnose EARLY_DYE_BLOB on low window Phred and secondary peak distortion", () => {
      const blobState: TraceMetricState = {
        sample_id: "DYE_BLOB_A09",
        mean_phred_score: 25.0,
        min_phred_in_window: 9.5,
        signal_to_noise_ratio: 18.0,
        peak_spacing_stdev: 2.8,
        uncalled_secondary_peaks_ratio: 0.22,
        deconvolution_r_squared: 0.60,
        predicted_indel_efficiencies: { "0": 0.9, "+1": 0.1 },
      };

      const result = evaluateTraceMetrics(blobState);

      expect(result.qc_status).toBe("FAIL_UNREADABLE");
      expect(result.failure_mode).toBe("EARLY_DYE_BLOB");
      expect(result.passes_gate).toBe(false);
    });
  });


  describe("Null Deconvolution R2 Behavior", () => {
    it("should handle null R2 and evaluate based on efficiencies if present", () => {
      const state: TraceMetricState = {
        sample_id: "NULL_R2",
        mean_phred_score: 38.0,
        min_phred_in_window: 30.0,
        signal_to_noise_ratio: 25.0,
        peak_spacing_stdev: 2.0,
        uncalled_secondary_peaks_ratio: 0.10,
        deconvolution_r_squared: null,
        predicted_indel_efficiencies: { "+1": 0.90, "0": 0.10 },
      };
      const result = evaluateTraceMetrics(state);
      expect(result.qc_status).toBe("WARN_MARGINAL_QUALITY");
      expect(result.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
      expect(result.clone_action).toBe("RE_SEQUENCE");
    });
    
    it("should default to UNEDITED_WILD_TYPE with WARN_MARGINAL_QUALITY if efficiencies are empty and R2 is null", () => {
      const state: TraceMetricState = {
        sample_id: "NULL_R2_EMPTY",
        mean_phred_score: 38.0,
        min_phred_in_window: 30.0,
        signal_to_noise_ratio: 25.0,
        peak_spacing_stdev: 2.0,
        uncalled_secondary_peaks_ratio: 0.10,
        deconvolution_r_squared: null,
        predicted_indel_efficiencies: {},
      };
      const result = evaluateTraceMetrics(state);
      expect(result.qc_status).toBe("WARN_MARGINAL_QUALITY");
      expect(result.genotype_classification).toBe("UNEDITED_WILD_TYPE");
      expect(result.clone_action).toBe("RE_SEQUENCE");
    });
  });

  describe("Gate calibration and extensibility", () => {
    it("should strictly block unreadable and marginal traces from the assessment (passes_gate = false)", () => {
      const marginalState: TraceMetricState = {
        sample_id: "MARGINAL_SAMPLE",
        mean_phred_score: 26.5,
        min_phred_in_window: 18.0,
        signal_to_noise_ratio: 16.0,
        peak_spacing_stdev: 2.2,
        uncalled_secondary_peaks_ratio: 0.18,
        deconvolution_r_squared: 0.65,
        predicted_indel_efficiencies: { "-1": 0.85, "0": 0.15 },
      };

      const result = evaluateTraceMetrics(marginalState);
      expect(result.qc_status).toBe("WARN_MARGINAL_QUALITY");
      expect(result.confidence_score).toBeLessThan(0.85);
      expect(result.passes_gate).toBe(false);
    });

    it("should respect custom gateThreshold if specified", () => {
      const evaluator = new SangerQcEvaluator({ gateThreshold: 0.95 });
      const passState: TraceMetricState = {
        sample_id: "GOOD_SAMPLE",
        mean_phred_score: 33.0,
        min_phred_in_window: 24.0,
        signal_to_noise_ratio: 24.0,
        peak_spacing_stdev: 1.8,
        uncalled_secondary_peaks_ratio: 0.12,
        deconvolution_r_squared: 0.90,
        predicted_indel_efficiencies: { "-1": 0.90, "0": 0.10 },
      };

      const normalResult = evaluateTraceMetrics(passState, { gateThreshold: 0.85 });
      expect(normalResult.passes_gate).toBe(true);

      const strictResult = evaluator.evaluate(passState);
      if (strictResult.confidence_score < 0.95) {
        expect(strictResult.passes_gate).toBe(false);
      }
    });
  });
});

describe("Rubric dimension consistency across a metric grid", () => {
  const indelMixes: Record<string, Record<string, number>> = {
    wild_type: { "0": 0.98, "-1": 0.02 },
    biallelic_frameshift: { "-1": 0.52, "+1": 0.45, "0": 0.03 },
    heterozygous: { "0": 0.5, "-1": 0.5 },
    in_frame: { "-3": 0.9, "0": 0.1 },
  };

  const states: TraceMetricState[] = [];
  for (const snr of [8, 11, 15, 25])
    for (const phred of [18, 26, 35, 40])
      for (const minWindow of [10, 18, 25, 32])
        for (const stdev of [1.5, 3.5, 6])
          for (const secondary of [0.1, 0.3, 0.5])
            for (const r2 of [0.3, 0.6, 0.8, 0.95])
              for (const [mixName, mix] of Object.entries(indelMixes))
                states.push({
                  sample_id: `GRID_${snr}_${phred}_${minWindow}_${stdev}_${secondary}_${r2}_${mixName}`,
                  mean_phred_score: phred,
                  min_phred_in_window: minWindow,
                  signal_to_noise_ratio: snr,
                  peak_spacing_stdev: stdev,
                  uncalled_secondary_peaks_ratio: secondary,
                  deconvolution_r_squared: r2,
                  predicted_indel_efficiencies: mix,
                });

  for (const targetGoal of ["BIALLELIC_KO", "ANY_EDIT"] as const)
  for (const copyNumber of [undefined, 1, 3]) {
    it(`keeps qc_status, failure_mode and clone_action consistent (${targetGoal}, ${copyNumber ?? 2} copies)`, () => {
      const evaluator = new SangerQcEvaluator({ targetGoal, copyNumber });
      for (const state of states) {
        const d = evaluator.evaluate(state);
        const ctx = `${state.sample_id} -> ${d.qc_status}/${d.failure_mode}/${d.clone_action}`;
        // The rubric has no "unknown" failure mode, so WARN/FAIL may still report NONE
        if (d.qc_status === "PASS") expect(d.failure_mode, ctx).toBe("NONE");
        if (d.clone_action === "PICK_AND_EXPAND") expect(d.qc_status, ctx).toBe("PASS");
        // A failed read is repeated, unless it failed because the well is mixed, which
        // reading it again cannot fix
        if (d.qc_status === "FAIL_UNREADABLE") {
          expect(["RE_SEQUENCE", "DISCARD"], ctx).toContain(d.clone_action);
          if (d.failure_mode !== "POLYCLONAL_CONTAMINATION") {
            expect(d.clone_action, ctx).toBe("RE_SEQUENCE");
            expect(d.genotype_classification, ctx).toBe("NOT_CALLED");
          }
        }
      }
    });
  }

  it("metric checks agree with the read-quality verdict", () => {
    const evaluator = new SangerQcEvaluator();
    for (const state of states) {
      const d = evaluator.evaluate(state);
      const statuses = d.metric_checks.map((c) => c.status);
      const ctx = `${state.sample_id} -> ${d.qc_status} [${statuses.join(",")}]`;
      expect(statuses.includes("fail"), ctx).toBe(d.qc_status === "FAIL_UNREADABLE");
      // A PASS with a warning metric is one of classifyQc's pass exceptions
      if (d.qc_status === "WARN_MARGINAL_QUALITY") expect(statuses, ctx).toContain("warn");
      if (!statuses.includes("warn") && !statuses.includes("fail")) expect(d.qc_status, ctx).toBe("PASS");
    }
  });
});

describe("Copy-number-aware genotypes", () => {
  const clean = (mix: Record<string, number>): TraceMetricState => ({
    sample_id: "CN", mean_phred_score: 40, min_phred_in_window: 34, signal_to_noise_ratio: 30,
    peak_spacing_stdev: 1.5, uncalled_secondary_peaks_ratio: 0.1, deconvolution_r_squared: 0.95,
    predicted_indel_efficiencies: mix, editing_mode: "KNOCKOUT",
  });
  const call = (mix: Record<string, number>, copyNumber?: number) => new SangerQcEvaluator({ copyNumber }).evaluate(clean(mix));

  it("explains a knockout by the copies of the locus", () => {
    const d = call({ "-1": 0.34, "+1": 0.33, "-4": 0.33 }, 3);
    expect(d.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
    expect(d.clone_action).toBe("PICK_AND_EXPAND");
    expect(d.reasons.join(" ")).toContain("Frameshifts on all 3 copies");
  });

  it("reads one unedited copy in four as a heterozygous clone, not a mosaic", () => {
    const mix = { "0": 0.25, "-1": 0.5, "+1": 0.25 };
    expect(call(mix)).toMatchObject({ genotype_classification: "POLYCLONAL_MOSAIC", clone_action: "DISCARD" });
    expect(call(mix, 4)).toMatchObject({ genotype_classification: "HETEROZYGOUS_KO_WT", clone_action: "RE_SEQUENCE" });
  });

  it("calls a triploid with one unedited copy heterozygous", () => {
    expect(call({ "0": 0.33, "-1": 0.35, "+2": 0.32 }, 3).genotype_classification).toBe("HETEROZYGOUS_KO_WT");
  });

  it("treats two alleles at a 1-copy locus as more than one clone", () => {
    const mix = { "-1": 0.5, "+1": 0.5 };
    expect(call(mix).clone_action).toBe("PICK_AND_EXPAND"); // diploid: compound heterozygous knockout
    const d = call(mix, 1);
    expect(d.genotype_classification).toBe("POLYCLONAL_MOSAIC");
    expect(d.clone_action).toBe("DISCARD");
    expect(call({ "-1": 0.97, "0": 0.03 }, 1).genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
  });

  it("changes nothing at 2 copies or when the mixture fits no whole number of copies", () => {
    for (const mix of [{ "-1": 0.5, "0": 0.5 }, { "-1": 0.52, "+1": 0.45, "0": 0.03 }, { "-1": 0.6, "-3": 0.25, "0": 0.15 }]) {
      const base = call(mix);
      for (const cn of [undefined, 2]) expect(call(mix, cn)).toMatchObject({ genotype_classification: base.genotype_classification, clone_action: base.clone_action });
    }
    expect(copyNumberGenotype(clean({ "-1": 0.6, "-3": 0.4 }), 3)).toBeNull(); // 60/40 fits no 3-copy split
  });
});
