/**
 * The protein report for a base-edited sample.
 *
 * Two things are easy to get wrong here. A base editor changes no length, so the indel fit
 * counts the converted molecules among the unedited ones and the two must not be added
 * together. And a nonsense base edit makes a premature stop without a frameshift, which is
 * the whole point of a cytosine knockout, so a summary that looks only at frameshifts
 * misses it entirely.
 */

import { SangerQcEvaluator } from "@tracepulse/rules";
import { describe, expect, it } from "vitest";
import { ReasoningEngine } from "../src/pipeline.js";
import type { BiologicalAssessmentReport, TraceMetricState } from "../src/types.js";

const engine = new ReasoningEngine({ forceOffline: true });
const evaluator = new SangerQcEvaluator();
const ids = { transcript_id: "ENST00000263621", uniprot_accession: "P08246" };

const state = (efficiencies: Record<string, number>, conversion: number): TraceMetricState => ({
  sample_id: "BE_TEST",
  mean_phred_score: 38,
  min_phred_in_window: 30,
  signal_to_noise_ratio: 28,
  peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.1,
  deconvolution_r_squared: 0.97,
  predicted_indel_efficiencies: efficiencies,
  editing_mode: "BASE_EDITING",
  base_edit_target_conversion: conversion,
  base_edit_bystander_max: 0,
});

// In the ELANE cDNA position 426 is the C of a CAG at codon 134, so C>T there makes a stop:
// the nonsense base edit of the example panel's CBE module, c.400C>T p.Gln134Ter
const NONSENSE_CDNA_POS = 426;
const NONSENSE_RESIDUE = 134;

async function report(conversion: number, indels: Record<string, number>): Promise<BiologicalAssessmentReport> {
  const metric = state(indels, conversion);
  return (await engine.evaluateTrace({
    metric_state: metric,
    qc_decision: evaluator.evaluate(metric),
    ...ids,
    cut_site_cdna: NONSENSE_CDNA_POS,
    templated_allele: {
      edits: [{ cdna_pos: NONSENSE_CDNA_POS, ref: "C", alt: "T" }],
      efficiency: conversion,
      label: "CBE",
      shares_the_unedited_allele: true,
    },
  })) as BiologicalAssessmentReport;
}

describe("a base-edited sample", () => {
  it("does not count the converted molecules twice", async () => {
    const r = await report(0.976, { "0": 0.9648, "+6": 0.009, "-10": 0.0063 });
    const total = r.alleles.reduce((sum, a) => sum + a.efficiency, 0);
    expect(total).toBeGreaterThan(0.9);
    expect(total).toBeLessThan(1.05);
    // What is left unedited is what the conversion did not take
    expect(r.editing_summary.wildtype_efficiency).toBeLessThan(0.05);
  });

  it("reports the conversion as the editing efficiency", async () => {
    const r = await report(0.5, { "0": 0.98, "+1": 0.01 });
    expect(r.editing_summary.dominant_indel).toBe("CBE");
    expect(r.editing_summary.total_editing_efficiency).toBeGreaterThan(0.5);
    expect(r.editing_summary.wildtype_efficiency).toBeCloseTo(0.48, 2);
  });

  it("weighs a premature stop that carries no frameshift", async () => {
    const r = await report(0.976, { "0": 0.9648, "+6": 0.009 });
    const be = r.alleles.find((a) => a.kind === "templated")!;
    expect(be.ptc_detected).toBe(true);
    expect(be.is_frameshift).toBe(false);
    expect(be.ptc_residue_index).toBe(NONSENSE_RESIDUE);
    // The nonsense allele is nearly the whole sample, so this is not a minor byproduct
    expect(r.nmd_overall_call.functional_knockout_certainty).not.toBe("LOW");
    expect(r.nmd_overall_call.nmd_mechanism).not.toMatch(/minor byproduct/);
  });

  it("maps the truncation onto the protein domains", async () => {
    const r = await report(0.9, { "0": 0.98 });
    expect(r.domain_disruption.ptc_residue_index).toBe(
      r.alleles.find((a) => a.kind === "templated")!.ptc_residue_index
    );
  });

  it("leaves an HDR run's own bookkeeping alone", async () => {
    // quantify_hdr already separates the edit from the unedited allele, so nothing is subtracted
    const metric = state({ "0": 0.5, "-1": 0.02 }, 0);
    const r = (await engine.evaluateTrace({
      metric_state: { ...metric, editing_mode: "HDR" },
      qc_decision: evaluator.evaluate(metric),
      ...ids,
      cut_site_cdna: NONSENSE_CDNA_POS,
      templated_allele: { edits: [{ cdna_pos: NONSENSE_CDNA_POS, ref: "C", alt: "T" }], efficiency: 0.47, label: "HDR" },
    })) as BiologicalAssessmentReport;
    expect(r.editing_summary.wildtype_efficiency).toBeCloseTo(0.5, 4);
  });
});
