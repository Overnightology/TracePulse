/**
 * Two decisions the ELANE promoter run got wrong: a non-coding edit judged by reading
 * frame, and a genotype published for a read that failed the quality gate.
 */

import { describe, expect, it } from "vitest";
import { SangerQcEvaluator, type TraceMetricState } from "./index.js";

const clean = (mix: Record<string, number>): TraceMetricState => ({
  sample_id: "s1",
  mean_phred_score: 40,
  min_phred_in_window: 38,
  signal_to_noise_ratio: 22,
  peak_spacing_mean: 12,
  peak_spacing_stdev: 1.9,
  uncalled_secondary_peaks_ratio: 0.07,
  deconvolution_r_squared: 0.97,
  predicted_indel_efficiencies: mix,
  editing_mode: "KNOCKOUT",
  base_edit_target_conversion: null,
  base_edit_bystander_max: null,
  hdr_efficiency: null,
  prime_edit_efficiency: null,
});

describe("a non-coding edit is not judged by reading frame", () => {
  // A 42 bp promoter excision is a multiple of three, which says nothing about it.
  const excision = clean({ "0": 0.02, "-42": 0.96 });
  const heterozygous = clean({ "0": 0.49, "-42": 0.48 });

  it("does not call a promoter excision an in-frame edit", () => {
    const d = new SangerQcEvaluator({ cutInCoding: false }).evaluate(excision);
    expect(d.genotype_classification).toBe("NON_CODING_EDIT_ALL_COPIES");
    expect(d.clone_action).toBe("PICK_AND_EXPAND");
  });

  it("holds back a clone that kept an unedited copy", () => {
    const d = new SangerQcEvaluator({ cutInCoding: false, targetGoal: "BIALLELIC_KO" }).evaluate(heterozygous);
    expect(d.genotype_classification).toBe("NON_CODING_EDIT_WITH_WT");
    expect(d.clone_action).not.toBe("PICK_AND_EXPAND");
  });

  it("still judges a coding edit by frame", () => {
    const d = new SangerQcEvaluator({ cutInCoding: true }).evaluate(clean({ "0": 0.02, "-3": 0.96 }));
    expect(d.genotype_classification).toBe("IN_FRAME_EDIT_ONLY");
  });

  it("judges by frame when the cut has not been placed", () => {
    const d = new SangerQcEvaluator().evaluate(clean({ "0": 0.02, "-3": 0.96 }));
    expect(d.genotype_classification).toBe("IN_FRAME_EDIT_ONLY");
  });
});

describe("a read that fails the gate is not genotyped", () => {
  const failed: TraceMetricState = {
    ...clean({ "0": 0.56, "-5": 0.05, "-2": 0.05, "+3": 0.05 }),
    mean_phred_score: 14,
    min_phred_in_window: 6,
    signal_to_noise_ratio: 4,
    deconvolution_r_squared: 0.7,
  };

  it("withholds the genotype and asks for the read again", () => {
    const d = new SangerQcEvaluator().evaluate(failed);
    expect(d.qc_status).toBe("FAIL_UNREADABLE");
    expect(d.genotype_classification).toBe("NOT_CALLED");
    expect(d.clone_action).toBe("RE_SEQUENCE");
  });
});

describe("an edit under the allele floor is reported as a limit, not an absence", () => {
  it("says so in the reasons when a small allele is present", () => {
    const d = new SangerQcEvaluator().evaluate(clean({ "0": 0.94, "-1": 0.06 }));
    expect(d.genotype_classification).toBe("UNEDITED_WILD_TYPE");
    expect(d.reasons.join(" ")).toMatch(/below the .* floor|limit of the read/i);
  });
});

describe("a mixed non-coding well", () => {
  it("is described without the frame breakdown", () => {
    const mixed = clean({ "0": 0.25, "-42": 0.38, "-1": 0.35 });
    const d = new SangerQcEvaluator({ cutInCoding: false }).evaluate(mixed);
    expect(d.genotype_classification).toBe("POLYCLONAL_MOSAIC");
    const reason = d.reasons.find((r) => r.startsWith("[genotype_classification]")) ?? "";
    expect(reason).not.toMatch(/Frameshift|In-Frame/);
    expect(reason).toMatch(/outside the coding sequence/);
  });
});
