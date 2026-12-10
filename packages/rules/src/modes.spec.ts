import { describe, expect, it } from "vitest";
import { SangerQcEvaluator, TraceMetricState } from "./index.js";

const clean: TraceMetricState = {
  sample_id: "MODE",
  mean_phred_score: 40,
  min_phred_in_window: 30,
  signal_to_noise_ratio: 30,
  peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.05,
  deconvolution_r_squared: 0.95,
  predicted_indel_efficiencies: { "0": 1.0 },
};

const be = (conversion: number, bystander = 0): TraceMetricState => ({
  ...clean,
  editing_mode: "BASE_EDITING",
  base_edit_target_conversion: conversion,
  base_edit_bystander_max: bystander,
});

const hdr = (h: number, rest: Record<string, number>): TraceMetricState => ({
  ...clean,
  editing_mode: "HDR",
  hdr_efficiency: h,
  predicted_indel_efficiencies: rest,
});

const pe = (h: number, rest: Record<string, number>): TraceMetricState => ({
  ...clean,
  editing_mode: "PRIME_EDITING",
  prime_edit_efficiency: h,
  predicted_indel_efficiencies: rest,
});

describe("editing modes", () => {
  const ev = new SangerQcEvaluator();

  it("base editing: homozygous clone is picked", () => {
    const d = ev.evaluate(be(0.93));
    expect(d.genotype_classification).toBe("BASE_EDITED_HOMOZYGOUS");
    expect(d.clone_action).toBe("PICK_AND_EXPAND");
  });

  it("base editing: bystander edits block picking", () => {
    expect(ev.evaluate(be(0.93, 0.3)).clone_action).toBe("RE_SEQUENCE");
  });

  it("base editing: heterozygous depends on target goal", () => {
    expect(ev.evaluate(be(0.5)).genotype_classification).toBe("BASE_EDITED_HETEROZYGOUS");
    expect(ev.evaluate(be(0.5)).clone_action).toBe("RE_SEQUENCE");
    expect(new SangerQcEvaluator({ targetGoal: "ANY_EDIT" }).evaluate(be(0.5)).clone_action).toBe("PICK_AND_EXPAND");
  });

  it("base editing: unedited and mosaic are discarded", () => {
    expect(ev.evaluate(be(0.04)).genotype_classification).toBe("UNEDITED_WILD_TYPE");
    expect(ev.evaluate(be(0.04)).clone_action).toBe("DISCARD");
    expect(ev.evaluate(be(0.75)).genotype_classification).toBe("POLYCLONAL_MOSAIC");
    expect(ev.evaluate(be(0.75)).clone_action).toBe("DISCARD");
  });

  it("HDR: homozygous, heterozygous and HDR with indel", () => {
    expect(ev.evaluate(hdr(0.9, { "0": 0.1 })).genotype_classification).toBe("HDR_HOMOZYGOUS");
    expect(ev.evaluate(hdr(0.9, { "0": 0.1 })).clone_action).toBe("PICK_AND_EXPAND");
    expect(ev.evaluate(hdr(0.5, { "0": 0.5 })).genotype_classification).toBe("HDR_HETEROZYGOUS");
    const withIndel = ev.evaluate(hdr(0.5, { "0": 0.02, "-1": 0.48 }));
    expect(withIndel.genotype_classification).toBe("HDR_WITH_INDEL");
    expect(withIndel.clone_action).toBe("RE_SEQUENCE");
  });

  it("HDR absent falls back to knockout logic", () => {
    const d = ev.evaluate(hdr(0.02, { "-1": 0.5, "+1": 0.46, "0": 0.02 }));
    expect(d.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
  });

  it("prime editing: homozygous, heterozygous and prime edit with indel", () => {
    expect(ev.evaluate(pe(0.9, { "0": 0.1 })).genotype_classification).toBe("PRIME_EDITED_HOMOZYGOUS");
    expect(ev.evaluate(pe(0.9, { "0": 0.1 })).clone_action).toBe("PICK_AND_EXPAND");
    expect(ev.evaluate(pe(0.5, { "0": 0.5 })).genotype_classification).toBe("PRIME_EDITED_HETEROZYGOUS");
    expect(ev.evaluate(pe(0.5, { "0": 0.5 })).clone_action).toBe("RE_SEQUENCE");
    expect(new SangerQcEvaluator({ targetGoal: "ANY_EDIT" }).evaluate(pe(0.5, { "0": 0.5 })).clone_action).toBe("PICK_AND_EXPAND");
    const withIndel = ev.evaluate(pe(0.5, { "0": 0.02, "-2": 0.48 }));
    expect(withIndel.genotype_classification).toBe("PRIME_EDITED_WITH_INDEL");
    expect(withIndel.clone_action).toBe("RE_SEQUENCE");
  });

  it("prime editing: mosaic is discarded, unedited falls back to indel logic", () => {
    const mosaic = ev.evaluate(pe(0.2, { "0": 0.8 }));
    expect(mosaic.genotype_classification).toBe("POLYCLONAL_MOSAIC");
    expect(mosaic.clone_action).toBe("DISCARD");
    expect(ev.evaluate(pe(0.01, { "0": 0.99 })).genotype_classification).toBe("UNEDITED_WILD_TYPE");
    expect(ev.evaluate(pe(0.01, { "0": 0.99 })).clone_action).toBe("DISCARD");
  });

  it("QC failure still wins over mode", () => {
    const d = ev.evaluate({ ...be(0.95), signal_to_noise_ratio: 5 });
    expect(d.qc_status).toBe("FAIL_UNREADABLE");
    expect(d.clone_action).toBe("RE_SEQUENCE");
    expect(d.genotype_classification).toBe("NOT_CALLED");
  });

  it("states without editing_mode behave as knockout", () => {
    const d = ev.evaluate({ ...clean, predicted_indel_efficiencies: { "-1": 0.5, "+1": 0.48, "0": 0.02 } });
    expect(d.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
  });
});
