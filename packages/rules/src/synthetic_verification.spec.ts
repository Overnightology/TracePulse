/**
 * Automated Verification Suite for 20 Synthetic Control Traces
 *
 * Verifies that the rule engine's quality gate deterministically evaluates
 * all 20 benchmark Sanger traces across 6 biological/technical categories
 * against SangerQcRubric.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { SangerQcEvaluator, TraceMetricState } from "./index.js";

interface SyntheticTraceEntry extends TraceMetricState {
  ground_truth?: {
    qc_status: string;
    failure_mode: string;
    genotype_classification: string;
    clone_action: string;
    alleles: Record<string, number>;
  };
}

function loadSyntheticBenchmarks(): SyntheticTraceEntry[] {
  const possiblePaths = [
    path.resolve(process.cwd(), "../../tests/fixtures/synthetic_20_traces_metrics.json"),
    path.resolve(process.cwd(), "tests/fixtures/synthetic_20_traces_metrics.json"),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, "utf-8");
      return JSON.parse(raw);
    }
  }

  throw new Error(
    `Synthetic benchmark fixture not found. Searched in: ${possiblePaths.join(", ")}`
  );
}

describe("Synthetic benchmark verification, 20 traces", () => {
  const benchmarks = loadSyntheticBenchmarks();
  const evaluator = new SangerQcEvaluator();

  it("should contain exactly 20 synthetic benchmark traces", () => {
    expect(benchmarks).toHaveLength(20);
  });

  describe("Group 1: Pure Wild-Type Controls (5 Traces)", () => {
    const wtTraces = benchmarks.filter((t) => t.sample_id.startsWith("SYN_0") && t.sample_id.includes("_WT_"));

    it("should find exactly 5 WT control traces", () => {
      expect(wtTraces).toHaveLength(5);
    });

    it.each(wtTraces)(
      "should evaluate WT trace '$sample_id' as UNEDITED_WILD_TYPE, PASS, Gate=PASSED",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.qc_status).toBe("PASS");
        expect(decision.failure_mode).toBe("NONE");
        expect(decision.genotype_classification).toBe("UNEDITED_WILD_TYPE");
        expect(decision.confidence_score).toBeGreaterThanOrEqual(0.85);
        expect(decision.passes_gate).toBe(true);
      }
    );
  });

  describe("Group 2: Biallelic Frameshift Knockouts (5 Traces)", () => {
    const koTraces = benchmarks.filter((t) => t.sample_id.includes("_KO_"));

    it("should find exactly 5 Biallelic KO traces", () => {
      expect(koTraces).toHaveLength(5);
    });

    it.each(koTraces)(
      "should evaluate KO trace '$sample_id' as BIALLELIC_FRAME_SHIFT_KO, PASS, PICK_AND_EXPAND, Gate=PASSED",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.qc_status).toBe("PASS");
        expect(decision.failure_mode).toBe("NONE");
        expect(decision.genotype_classification).toBe("BIALLELIC_FRAME_SHIFT_KO");
        expect(decision.clone_action).toBe("PICK_AND_EXPAND");
        expect(decision.confidence_score).toBeGreaterThanOrEqual(0.85);
        expect(decision.passes_gate).toBe(true);
      }
    );
  });

  describe("Group 3: Heterozygous KO / WT Clones (3 Traces)", () => {
    const hetTraces = benchmarks.filter((t) => t.sample_id.includes("_HET_"));

    it("should find exactly 3 Heterozygous traces", () => {
      expect(hetTraces).toHaveLength(3);
    });

    it.each(hetTraces)(
      "should classify heterozygous edit '$sample_id' as HETEROZYGOUS_KO_WT, RE_SEQUENCE",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.genotype_classification).toBe("HETEROZYGOUS_KO_WT");
        expect(decision.clone_action).toBe("RE_SEQUENCE");
      }
    );
  });

  describe("Group 4: In-Frame Edits (2 Traces)", () => {
    const infTraces = benchmarks.filter((t) => t.sample_id.includes("_INF_"));

    it("should find exactly 2 in-frame edit traces", () => {
      expect(infTraces).toHaveLength(2);
    });

    it.each(infTraces)(
      "should classify in-frame edit '$sample_id' as IN_FRAME_EDIT_ONLY",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.genotype_classification).toBe("IN_FRAME_EDIT_ONLY");
      }
    );
  });

  describe("Group 5: Polyclonal Mosaics (2 Traces)", () => {
    const mosTraces = benchmarks.filter((t) => t.sample_id.includes("_MOS_"));

    it("should find exactly 2 mosaic traces", () => {
      expect(mosTraces).toHaveLength(2);
    });

    it.each(mosTraces)(
      "should classify mosaic trace '$sample_id' as POLYCLONAL_MOSAIC",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.genotype_classification).toBe("POLYCLONAL_MOSAIC");
      }
    );
  });

  describe("Group 6: Physical Wet-Lab Failures (3 Traces)", () => {
    const failTraces = benchmarks.filter((t) => t.sample_id.includes("_FAIL_"));

    it("should find exactly 3 wet-lab failure traces", () => {
      expect(failTraces).toHaveLength(3);
    });

    it.each(failTraces)(
      "should fail QC and block the assessment for failed trace '$sample_id'",
      (trace) => {
        const decision = evaluator.evaluate(trace);

        expect(decision.sample_id).toBe(trace.sample_id);
        expect(decision.qc_status).toBe("FAIL_UNREADABLE");
        expect(decision.confidence_score).toBeLessThan(0.85);
        expect(decision.passes_gate).toBe(false);
      }
    );

    it("should diagnose LOW_TEMPLATE_CONCENTRATION on SYN_18_FAIL_low_template", () => {
      const trace = benchmarks.find((t) => t.sample_id === "SYN_18_FAIL_low_template")!;
      const decision = evaluator.evaluate(trace);
      expect(decision.failure_mode).toBe("LOW_TEMPLATE_CONCENTRATION");
      expect(decision.passes_gate).toBe(false);
    });

    it("should diagnose PRIMER_DIMER_SLIPPAGE on SYN_19_FAIL_primer_dimer", () => {
      const trace = benchmarks.find((t) => t.sample_id === "SYN_19_FAIL_primer_dimer")!;
      const decision = evaluator.evaluate(trace);
      expect(decision.failure_mode).toBe("PRIMER_DIMER_SLIPPAGE");
      expect(decision.passes_gate).toBe(false);
    });

    it("should diagnose EARLY_DYE_BLOB on SYN_20_FAIL_dye_blob", () => {
      const trace = benchmarks.find((t) => t.sample_id === "SYN_20_FAIL_dye_blob")!;
      const decision = evaluator.evaluate(trace);
      expect(decision.failure_mode).toBe("EARLY_DYE_BLOB");
      expect(decision.passes_gate).toBe(false);
    });
  });
});
