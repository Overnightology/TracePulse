import * as fs from "node:fs";
import * as path from "node:path";
import { SangerQcEvaluator } from "@tracepulse/rules";
import { describe, expect, it } from "vitest";
import { ReasoningEngine } from "../src/pipeline.js";
import {
  BiologicalAssessmentReport,
  GateRejectionReport,
  AnnotationInput,
  TraceMetricState,
} from "../src/types.js";

function loadFixtureJson(relativePath: string): any {
  const possiblePaths = [
    path.resolve(process.cwd(), relativePath),
    path.resolve(process.cwd(), "../../", relativePath),
    
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, "utf-8"));
    }
  }

  throw new Error(`Fixture not found: ${relativePath}. Checked: ${possiblePaths.join(", ")}`);
}

describe("annotation pipeline and its quality gate", () => {
  const engine = new ReasoningEngine({ forceOffline: true });
  const evaluator = new SangerQcEvaluator();

  describe("Missing Identifiers", () => {
    it("should throw if transcript_id is missing", async () => {
      const payload: any = {
        metric_state: {},
        qc_decision: { passes_gate: true },
        uniprot_accession: "P08246",
        cut_site_cdna: 488,
      };
      await expect(engine.evaluateTrace(payload)).rejects.toThrow("Missing required field: transcript_id");
    });
    
    it("should find reverse-strand guide cut site", () => {
      // Forward text reads CCT (reverse-strand PAM) + revcomp(guide); cut is 3 nt 3' of the PAM
      const mockT: any = { cdna_sequence: "AAACCTGCGTAGCTAGCTAGCTAGCTATTT" };
      const guide = "TAGCTAGCTAGCTAGCTACGC"; // revcomp: GCGTAGCTAGCTAGCTAGCTA at index 6
      expect(engine["inferCutSiteCdna"](mockT, guide)).toBe(10);
    });

    it("should locate the example panel's sgRNA in the ELANE cDNA", async () => {
      const transcript = await engine["ensemblClient"].getTranscriptStructure("ENST00000263621");
      // CTGCGCGGAGGCCACTTCTG: plus strand at 0-based cDNA 170, CGG PAM 3' of it -> cut before 1-indexed 188
      expect(engine["inferCutSiteCdna"](transcript, "CTGCGCGGAGGCCACTTCTG")).toBe(188);
    });

    it("should throw when the guide has no valid PAM in the cDNA", () => {
      const mockT: any = { cdna_sequence: "AAAAAAGCGTAGCTAGCTAGCTAGCTATTT" };
      expect(() => engine["inferCutSiteCdna"](mockT, "TAGCTAGCTAGCTAGCTACGC")).toThrow("valid PAM");
    });
  });

  describe("Wet-Lab Prescription Consistency", () => {
    const baseState: TraceMetricState = {
      sample_id: "PRESCRIPTION_TEST",
      mean_phred_score: 36.0,
      min_phred_in_window: 28.0,
      signal_to_noise_ratio: 30.0,
      peak_spacing_stdev: 1.5,
      uncalled_secondary_peaks_ratio: 0.1,
      deconvolution_r_squared: 0.95,
      predicted_indel_efficiencies: {},
    };
    const ids = { transcript_id: "ENST00000263621", uniprot_accession: "P08246" };

    it("should keep PICK_AND_EXPAND when frameshift transcripts escape NMD", async () => {
      const state = { ...baseState, predicted_indel_efficiencies: { "-1": 0.96, "0": 0.04 } };
      const qc = evaluator.evaluate(state);
      expect(qc.clone_action).toBe("PICK_AND_EXPAND");

      // Cut in the terminal exon (exon 5 starts at cDNA 624) -> PTC escapes NMD
      const report = (await engine.evaluateTrace({
        metric_state: state,
        qc_decision: qc,
        ...ids,
        cut_site_cdna: 700,
      })) as BiologicalAssessmentReport;

      expect(report.nmd_overall_call.dominant_nmd_status).toBe("NMD_ESCAPE");
      expect(report.wet_lab_prescription.clone_action).toBe(qc.clone_action);
      expect(report.wet_lab_prescription.recommended_actions.join(" ")).not.toContain("Terminate culture");
      // The report makes no pick or discard call; that is the scientist's decision
      expect(report.markdown_report).not.toContain("Clonal Triage Action");
      expect(report.markdown_report).not.toContain(qc.clone_action);
    });

    it("should keep PICK_AND_EXPAND for in-frame clones under ANY_EDIT", async () => {
      const state = { ...baseState, predicted_indel_efficiencies: { "-3": 0.96, "0": 0.04 } };
      const qc = new SangerQcEvaluator({ targetGoal: "ANY_EDIT" }).evaluate(state);
      expect(qc.clone_action).toBe("PICK_AND_EXPAND");

      const report = (await engine.evaluateTrace({
        metric_state: state,
        qc_decision: qc,
        ...ids,
        cut_site_cdna: 188,
      })) as BiologicalAssessmentReport;

      expect(report.alleles[0].ptc_detected).toBe(false);
      expect(report.wet_lab_prescription.clone_action).toBe(qc.clone_action);
      expect(report.wet_lab_prescription.recommended_actions.join(" ")).not.toContain("Terminate culture");
    });
  });

  describe("Quality gate", () => {
    it("should strictly reject unreadable/failing traces and block an unsupported assessment", async () => {
      const failState: TraceMetricState = loadFixtureJson(
        "packages/rules/sample_fail.json"
      );
      const qcDecision = evaluator.evaluate(failState);

      expect(qcDecision.passes_gate).toBe(false);
      expect(qcDecision.qc_status).toBe("FAIL_UNREADABLE");

      const payload: AnnotationInput = {
        metric_state: failState,
        qc_decision: qcDecision,
        gene_symbol: "ELANE",
        transcript_id: "ENST00000263621",
        uniprot_accession: "P08246",
        cut_site_cdna: 488,
      };

      const result = await engine.evaluateTrace(payload);

      // Verify execution was halted by the quality gate
      expect(result.gated).toBe(true);
      const rejection = result as GateRejectionReport;
      expect(rejection.sample_id).toBe("CLONE_FAIL_TEST_02");
      expect(rejection.qc_status).toBe("FAIL_UNREADABLE");
      expect(rejection.reason).toContain("the quality gate rejected this read");
      expect(rejection.recommendation).toBeDefined();
      expect(rejection.reasons.length).toBeGreaterThan(0);
    });

    it("should reject synthetic failing traces from the 20-trace benchmark suite", async () => {
      const benchmarks: any[] = loadFixtureJson(
        "tests/fixtures/synthetic_20_traces_metrics.json"
      );
      const failingTrace = benchmarks.find((t) => t.sample_id === "SYN_19_FAIL_primer_dimer");
      expect(failingTrace).toBeDefined();

      const qcDecision = evaluator.evaluate(failingTrace);
      expect(qcDecision.passes_gate).toBe(false);

      const result = await engine.evaluateTrace({
        metric_state: failingTrace,
        qc_decision: qcDecision,
        transcript_id: "ENST00000263621",
        uniprot_accession: "P08246",
        cut_site_cdna: 488,
      });

      expect(result.gated).toBe(true);
      expect((result as GateRejectionReport).failure_mode).toBe("PRIMER_DIMER_SLIPPAGE");
      expect((result as GateRejectionReport).recommendation).toContain("agarose gel purification");
    });
  });

  describe("High-Confidence Knockout Clone Triage", () => {
    it("should generate complete biological assessment for CLONE_KO_TEST_01", async () => {
      const koState: TraceMetricState = loadFixtureJson(
        "packages/rules/sample_ko.json"
      );
      const qcDecision = evaluator.evaluate(koState);

      expect(qcDecision.passes_gate).toBe(true);
      expect(qcDecision.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
      expect(qcDecision.clone_action).toBe("PICK_AND_EXPAND");

      const payload: AnnotationInput = {
        metric_state: koState,
        qc_decision: qcDecision,
        gene_symbol: "ELANE",
        transcript_id: "ENST00000263621",
        uniprot_accession: "P08246",
        cut_site_cdna: 200,
      };

      const result = await engine.evaluateTrace(payload);
      expect(result.gated).toBe(false);

      const bioReport = result as BiologicalAssessmentReport;
      expect(bioReport.sample_id).toBe("CLONE_KO_TEST_01");
      expect(bioReport.gene_symbol).toBe("ELANE");
      expect(bioReport.transcript_id).toBe("ENST00000263621");
      expect(bioReport.uniprot_accession).toBe("P08246");

      // Editing stats
      expect(bioReport.editing_summary.frameshift_efficiency).toBeGreaterThanOrEqual(0.90);
      expect(bioReport.editing_summary.wildtype_efficiency).toBeLessThanOrEqual(0.05);

      // Allele breakdown
      expect(bioReport.alleles.length).toBeGreaterThanOrEqual(2);
      const dominant = bioReport.alleles[0];
      expect(dominant.shift_str).toBe("-1");
      expect(dominant.is_frameshift).toBe(true);
      expect(dominant.ptc_detected).toBe(true);
      expect(dominant.nmd_status).toBe("NMD_TRIGGERED");

      // NMD summary
      expect(bioReport.nmd_overall_call.dominant_nmd_status).toBe("NMD_TRIGGERED");
      expect(bioReport.nmd_overall_call.dominant_consequence).toBe("MESSENGER_RNA_DEGRADATION");
      expect(bioReport.nmd_overall_call.functional_knockout_certainty).toBe("VERY_HIGH");

      // Domain disruption: the stop falls inside the catalytic domain
      expect(bioReport.domain_disruption.disrupted_domains.map((d) => d.description)).toContain("Peptidase S1");
      expect(bioReport.domain_disruption.retained_domains).toHaveLength(0);

      // Wet-lab prescription
      expect(bioReport.wet_lab_prescription.clone_action).toBe("PICK_AND_EXPAND");
      expect(bioReport.wet_lab_prescription.recommended_actions.length).toBeGreaterThan(0);
      expect(bioReport.wet_lab_prescription.western_blot_prediction).toContain("Complete loss of canonical ~29.4 kDa");
      expect(bioReport.wet_lab_prescription.flow_cytometry_prediction).toContain("100% ELANE-negative");

      // Markdown report content
      expect(bioReport.markdown_report).toContain("# TracePulse Biological Assessment Report: CLONE_KO_TEST_01");
      expect(bioReport.markdown_report).toContain("BIALLELIC_FRAME_SHIFT_KO");
      expect(bioReport.markdown_report).toContain("MESSENGER_RNA_DEGRADATION");
      expect(bioReport.markdown_report).not.toContain("PICK_AND_EXPAND");
    });
  });

  describe("Edited ELANE Electropherogram Integration (elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1)", () => {
    it("should process elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1 deconvolution metrics and prescribe knockout expansion", async () => {
      // Reconstructed metrics from NNLS deconvolution of tests/fixtures/elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1
      const elaneEditedState: TraceMetricState = {
        sample_id: "M1_04_compound_het_del1_ins1",
        mean_phred_score: 38.5,
        min_phred_in_window: 28.2,
        signal_to_noise_ratio: 32.1,
        peak_spacing_stdev: 1.42,
        uncalled_secondary_peaks_ratio: 0.16,
        deconvolution_r_squared: 0.912,
        predicted_indel_efficiencies: {
          "+1": 0.22,
          "-1": 0.21,
          "+4": 0.14,
          "-2": 0.16,
          "+8": 0.11,
          "0": 0.06,
          "-3": 0.05,
          "+2": 0.05,
        },
      };

      const qcDecision = evaluator.evaluate(elaneEditedState);
      expect(qcDecision.passes_gate).toBe(true);
      expect(qcDecision.qc_status).toBe("PASS");

      const payload: AnnotationInput = {
        metric_state: elaneEditedState,
        qc_decision: qcDecision,
        gene_symbol: "ELANE",
        transcript_id: "ENST00000263621",
        uniprot_accession: "P08246",
        cut_site_cdna: 200,
      };

      const result = await engine.evaluateTrace(payload);
      expect(result.gated).toBe(false);

      const report = result as BiologicalAssessmentReport;
      expect(report.sample_id).toBe("M1_04_compound_het_del1_ins1");
      expect(report.editing_summary.total_editing_efficiency).toBeGreaterThanOrEqual(0.90);
      expect(report.editing_summary.frameshift_efficiency).toBeGreaterThanOrEqual(0.80);
      expect(report.nmd_overall_call.dominant_nmd_status).toBe("NMD_TRIGGERED");
      expect(report.domain_disruption.disrupted_domains.map((d) => d.description)).toContain("Peptidase S1");
      expect(report.wet_lab_prescription.clone_action).toBe("PICK_AND_EXPAND");
    });
  });

  describe("LLM Prompt Generation", () => {
    it("builds prompts from the computed assessment only", async () => {
      const koState: TraceMetricState = loadFixtureJson("packages/rules/sample_ko.json");
      const report = (await engine.evaluateTrace({
        metric_state: koState,
        qc_decision: evaluator.evaluate(koState),
        gene_symbol: "ELANE",
        transcript_id: "ENST00000263621",
        uniprot_accession: "P08246",
        cut_site_cdna: 200,
      })) as BiologicalAssessmentReport;
      expect(report.gated).toBe(false);

      const prompts = engine.buildLlmPrompt(report);
      expect(prompts.system).toContain("expert computational molecular biologist");
      expect(prompts.system).toContain("Grounding Contract");
      expect(prompts.user).toContain("CLONE_KO_TEST_01");
      expect(prompts.user).toContain("ELANE");
      expect(prompts.user).not.toMatch(/{{\w+}}/);
      const facts = JSON.parse(prompts.user.split("<assessment>")[1].split("</assessment>")[0]);
      expect(facts).toEqual(prompts.facts);
      expect(facts.genotype_call).toBe(report.genotype_call);
      expect(JSON.stringify(facts)).not.toContain("mutant_protein_sequence");
    });
  });
});
