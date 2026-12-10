import { describe, expect, it } from "vitest";
import { CohortAnomalyGate, SangerQcEvaluator, TraceMetricState } from "./index.js";

const clean: TraceMetricState = {
  sample_id: "POOL",
  mean_phred_score: 40,
  min_phred_in_window: 30,
  signal_to_noise_ratio: 30,
  peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.05,
  deconvolution_r_squared: 0.95,
  predicted_indel_efficiencies: { "0": 1.0 },
};

const mixed: TraceMetricState = { ...clean, predicted_indel_efficiencies: { "0": 0.4, "-1": 0.2, "-3": 0.2, "+1": 0.2 } };

describe("pool of edited cells", () => {
  const pool = new SangerQcEvaluator({ sampleSource: "POOL" });
  const clone = new SangerQcEvaluator({ sampleSource: "CLONE" });

  it("describes a mixed knockout pool by its outcome shares, not as a mosaic clone", () => {
    const d = pool.evaluate(mixed);
    expect(d.genotype_classification).toBe("EDITED_POOL");
    expect(d.clone_action).toBe("NOT_APPLICABLE");
    expect(d.reasons.join(" ")).toContain("frameshift 40.0%, in-frame 20.0%");
    // The same read from a clone is a mixed well
    expect(clone.evaluate(mixed).genotype_classification).toBe("POLYCLONAL_MOSAIC");
  });

  it("calls an unedited pool unedited", () => {
    expect(pool.evaluate(clean).genotype_classification).toBe("UNEDITED_WILD_TYPE");
  });

  it("reads base editing, HDR and prime editing pools by their edit share", () => {
    const be = pool.evaluate({ ...clean, editing_mode: "BASE_EDITING", base_edit_target_conversion: 0.5, base_edit_bystander_max: 0.1 });
    expect(be.genotype_classification).toBe("EDITED_POOL");
    const hdr = pool.evaluate({ ...clean, editing_mode: "HDR", hdr_efficiency: 0.2, predicted_indel_efficiencies: { "0": 0.5, "-1": 0.3 } });
    expect(hdr.genotype_classification).toBe("EDITED_POOL");
    const pe = pool.evaluate({ ...clean, editing_mode: "PRIME_EDITING", prime_edit_efficiency: 0.02, predicted_indel_efficiencies: { "0": 1.0 } });
    expect(pe.genotype_classification).toBe("UNEDITED_WILD_TYPE");
  });

  it("does not diagnose a pool's mixed signal as polyclonal contamination", () => {
    const noisy: TraceMetricState = {
      ...clean,
      mean_phred_score: 28,
      min_phred_in_window: 18,
      signal_to_noise_ratio: 21,
      peak_spacing_stdev: 2.4,
      uncalled_secondary_peaks_ratio: 0.42,
      deconvolution_r_squared: 0.55,
      predicted_indel_efficiencies: { "-1": 0.4, "+2": 0.3, "0": 0.3 },
    };
    expect(clone.evaluate(noisy).failure_mode).toBe("POLYCLONAL_CONTAMINATION");
    expect(pool.evaluate(noisy).failure_mode).not.toBe("POLYCLONAL_CONTAMINATION");
  });

  it("withholds the outcome of a pool read that failed on quality", () => {
    const d = pool.evaluate({ ...mixed, signal_to_noise_ratio: 5, mean_phred_score: 15 });
    expect(d.genotype_classification).toBe("NOT_CALLED");
    expect(d.clone_action).toBe("NOT_APPLICABLE");
  });

  it("raises no single-cell warning for a batch of pools", () => {
    const batch = Array.from({ length: 10 }, (_, i) => ({
      sample_id: `p${i}`,
      file_name: `p${i}.ab1`,
      metric_state: mixed,
      qc: clone.evaluate(mixed),
      error: false,
    }));
    const gate = new CohortAnomalyGate();
    expect(gate.validateBatch(batch, "KNOCKOUT", "CLONE").map((i) => i.code)).toEqual(["NOT_CLONAL"]);
    expect(gate.validateBatch(batch, "KNOCKOUT", "POOL")).toEqual([]);
  });
});
