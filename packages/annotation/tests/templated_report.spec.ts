/**
 * The protein-level report for a prime edit or a knock-in.
 *
 * Before the templated allele was translated, a run whose intended edit sat at 46 percent
 * was reported entirely through a 1 percent indel byproduct: that byproduct was named the
 * dominant allele, its premature stop drove the knockout certainty to VERY_HIGH, and it
 * was the protein sent for structure prediction. The edit itself appeared nowhere.
 */

import { SangerQcEvaluator } from "@tracepulse/rules";
import { describe, expect, it } from "vitest";
import { llmFacts, ReasoningEngine } from "../src/pipeline.js";
import type { BiologicalAssessmentReport, TraceMetricState } from "../src/types.js";

const engine = new ReasoningEngine({ forceOffline: true });
const evaluator = new SangerQcEvaluator();
const ids = { transcript_id: "ENST00000263621", uniprot_accession: "P08246" };

const state = (efficiencies: Record<string, number>): TraceMetricState => ({
  sample_id: "PE_TEST",
  mean_phred_score: 38,
  min_phred_in_window: 30,
  signal_to_noise_ratio: 28,
  peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.1,
  deconvolution_r_squared: 0.97,
  predicted_indel_efficiencies: efficiencies,
});

// A prime-edited well: unedited 52%, the edit 46%, and a +8 byproduct at 1%
async function primeEditedReport(): Promise<BiologicalAssessmentReport> {
  const metric = state({ "0": 0.5207, "+8": 0.0098 });
  return (await engine.evaluateTrace({
    metric_state: metric,
    qc_decision: evaluator.evaluate(metric),
    ...ids,
    cut_site_cdna: 666,
    templated_allele: { edits: [{ cdna_pos: 666, ref: "G", alt: "A" }], efficiency: 0.4582, label: "PE" },
  })) as BiologicalAssessmentReport;
}

describe("a prime-edited sample", () => {
  it("puts the edit in the allele table with its own protein", async () => {
    const report = await primeEditedReport();
    const pe = report.alleles.find((a) => a.kind === "templated");
    expect(pe).toBeDefined();
    expect(pe!.efficiency).toBeCloseTo(0.4582, 4);
    expect(pe!.shift_str).toBe("PE");
    expect(pe!.mutant_protein_sequence.length).toBeGreaterThan(100);
  });

  it("names the edit as the dominant allele, not the byproduct", async () => {
    const report = await primeEditedReport();
    expect(report.editing_summary.dominant_indel).toBe("PE");
  });

  it("counts the edit in the total editing efficiency", async () => {
    const report = await primeEditedReport();
    expect(report.editing_summary.total_editing_efficiency).toBeCloseTo(0.468, 3);
    expect(report.editing_summary.wildtype_efficiency).toBeCloseTo(0.5207, 4);
  });

  it("does not report a 1 percent byproduct with high confidence", async () => {
    const report = await primeEditedReport();
    expect(report.nmd_overall_call.functional_knockout_certainty).toBe("LOW");
    expect(report.nmd_overall_call.nmd_mechanism).toMatch(/1\.0% of the sample|minor byproduct/);
  });

  it("tells the assessment which allele came from the pegRNA", async () => {
    const facts = llmFacts(await primeEditedReport());
    const alleles = facts.alleles as { shift: string; kind: string; frequency: number }[];
    expect(alleles.find((a) => a.shift === "PE")?.kind).toBe("templated");
    expect(alleles.find((a) => a.shift === "0")?.kind).toBe("wild_type");
    expect(alleles.find((a) => a.shift === "+8")?.kind).toBe("indel");
  });

  it("leaves a knockout run exactly as it was", async () => {
    const metric = state({ "-1": 0.96, "0": 0.04 });
    const report = (await engine.evaluateTrace({
      metric_state: metric,
      qc_decision: evaluator.evaluate(metric),
      ...ids,
      cut_site_cdna: 666,
    })) as BiologicalAssessmentReport;
    expect(report.editing_summary.dominant_indel).toBe("-1");
    expect(report.editing_summary.total_editing_efficiency).toBeCloseTo(0.96, 4);
    expect(report.nmd_overall_call.functional_knockout_certainty).not.toBe("LOW");
  });

  it("keeps the indel alleles when the edit cannot be placed on the transcript", async () => {
    const metric = state({ "0": 0.5, "-1": 0.5 });
    const report = (await engine.evaluateTrace({
      metric_state: metric,
      qc_decision: evaluator.evaluate(metric),
      ...ids,
      cut_site_cdna: 666,
      // A reference base that is not there, so the edit is refused
      templated_allele: { edits: [{ cdna_pos: 666, ref: "QQ", alt: "TT" }], efficiency: 0.4, label: "PE" },
    })) as BiologicalAssessmentReport;
    expect(report.alleles.some((a) => a.kind === "templated")).toBe(false);
    expect(report.alleles.some((a) => a.shift === -1)).toBe(true);
  });
});
