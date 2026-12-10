import { describe, expect, it } from "vitest";
import {
  AdaptiveDspController,
  CohortAnomalyGate,
  LlmSafetyVerifier,
  PreFlightGate,
  RescueProtocolCompiler,
  CellLineGate,
  PairedReadConcordanceGate,
  StructureEvidenceGate,
  type StructureAllele,
  type CohortSample,
  type DesignInput,
} from "./gates.js";
import { SangerQcEvaluator } from "./evaluator.js";
import type { TraceMetricState } from "./schema.js";

const GUIDE = "GACCTAGCATGCAGTCAGTA";
const REF = "ATCGATCGATCGATCGATCG" + GUIDE + "TGG" + "CAGTCCATGACTGACTGACTGACTGACT";

const design = (over: Partial<DesignInput> = {}): DesignInput => ({
  mode: "KNOCKOUT", guide: GUIDE, pam: "NGG", guide_strand: "+", protospacer_start: 20, protospacer_end: 40, cut_index: 37, reference: REF, ...over,
});

describe("PreFlightGate", () => {
  const gate = new PreFlightGate();
  it("passes a plain knockout design", () => {
    expect(gate.validateDesign(design())).toEqual([]);
  });
  it("flags poly-T and extreme GC guides", () => {
    const codes = gate.validateDesign(design({ guide: "TTTTAAAATTTTAAAATTTT" })).map((i) => i.code);
    expect(codes).toEqual(["GUIDE_GC", "GUIDE_POLY_T"]);
  });
  it("warns when the edited allele can still be cut, and not after a PAM mutation", () => {
    const silent = REF.slice(0, 50) + "A" + REF.slice(51);
    expect(gate.validateDesign(design({ mode: "HDR", edited_sequence: silent, intended_edits: [{ reference_index: 50 }] })).map((i) => i.code)).toContain("RECUT_RISK");
    const pamBlocked = REF.slice(0, 41) + "C" + REF.slice(42);
    expect(gate.validateDesign(design({ mode: "HDR", edited_sequence: pamBlocked, intended_edits: [{ reference_index: 41 }] }))).toEqual([]);
  });
  it("warns about HDR edits far from the cut", () => {
    const edited = REF.slice(0, 55) + "A" + REF.slice(56);
    expect(gate.validateDesign(design({ mode: "HDR", edited_sequence: edited.replace("TGG", "TCG"), intended_edits: [{ reference_index: 55 }] })).map((i) => i.code)).toEqual(["EDIT_FAR_FROM_CUT"]);
  });
  it("checks the base-editing window for target bases", () => {
    // protospacer GACCTAGC…: positions 4–8 are C T A G C (Cs at 4 and 8, A at 6)
    const be = (type: "CBE" | "ABE", ws: number, we: number) =>
      gate.validateDesign(design({ mode: "BASE_EDITING", base_editor: { type, window_start: ws, window_end: we } })).map((i) => i.code);
    expect(be("CBE", 4, 8)).toEqual(["BYSTANDER_BASES"]);
    expect(be("ABE", 6, 6)).toEqual([]);
    expect(be("ABE", 4, 5)).toEqual(["NO_TARGET_BASE"]);
  });
});

const state = (over: Partial<TraceMetricState> = {}): TraceMetricState => ({
  sample_id: "s", mean_phred_score: 35, min_phred_in_window: 25, signal_to_noise_ratio: 30, peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.1, deconvolution_r_squared: 0.95, predicted_indel_efficiencies: { "0": 1 }, ...over,
});

describe("AdaptiveDspController", () => {
  const dsp = new AdaptiveDspController();
  it("leaves good fits and unreadable traces alone", () => {
    expect(dsp.tune(state())).toBeNull();
    expect(dsp.tune(state({ deconvolution_r_squared: 0.3, signal_to_noise_ratio: 5 }))).toBeNull();
  });
  it("widens the indel range when the fit leans on the largest deletion", () => {
    const r = dsp.tune(state({ deconvolution_r_squared: 0.6, predicted_indel_efficiencies: { "0": 0.5, "-15": 0.3, "-14": 0.1 } }));
    expect(r?.settings).toEqual({ shift_range: [-30, 20], window_length: 60 });
  });
  it("shortens the window for irregular spacing", () => {
    const r = dsp.tune(state({ deconvolution_r_squared: 0.6, peak_spacing_stdev: 3.0, predicted_indel_efficiencies: { "0": 0.5, "-1": 0.5 } }));
    expect(r?.settings).toEqual({ shift_range: [-15, 10], window_length: 36 });
    expect(r?.reason).toContain("window shortened");
  });
});

describe("CohortAnomalyGate", () => {
  const ev = new SangerQcEvaluator();
  const sample = (file_name: string, over: Partial<TraceMetricState> = {}, error = false): CohortSample => {
    const m = error ? null : state({ sample_id: file_name, ...over });
    return { sample_id: file_name, file_name, metric_state: m, qc: m ? ev.evaluate(m) : null, error };
  };
  const gate = new CohortAnomalyGate();

  it("flags an edited negative control", () => {
    const issues = gate.validateBatch([sample("A1_NTC.ab1", { predicted_indel_efficiencies: { "0": 0.6, "-1": 0.4 } }), sample("A2_clone.ab1")]);
    expect(issues.map((i) => i.code)).toEqual(["CONTROL_EDITED"]);
    expect(gate.validateBatch([sample("A1_NTC.ab1"), sample("A2_clone.ab1")])).toEqual([]);
  });
  it("flags run-wide failures and non-clonal plates", () => {
    const failed = Array.from({ length: 10 }, (_, i) => sample(`w${i}.ab1`, {}, i < 6));
    expect(gate.validateBatch(failed).map((i) => i.code)).toContain("RUN_FAILURE");
    const mixed = Array.from({ length: 10 }, (_, i) => sample(`w${i}.ab1`, { predicted_indel_efficiencies: { "0": 0.4, "-1": 0.2, "-3": 0.2, "+1": 0.2 } }));
    expect(gate.validateBatch(mixed).map((i) => i.code)).toEqual(["NOT_CLONAL"]);
  });
});

describe("LlmSafetyVerifier", () => {
  const facts = {
    genotype_call: "BIALLELIC_FRAME_SHIFT_KO",
    editing_summary: { frameshift_efficiency: 0.97, wildtype_efficiency: 0.03 },
    alleles: [{ shift: "-1", frequency: 0.62, premature_stop_residue: 84, nmd_status: "NMD_TRIGGERED" }],
    domains: { cut_residue: 67 },
    recommendation: { clone_action: "PICK_AND_EXPAND" },
  };
  const v = new LlmSafetyVerifier();

  it("accepts text grounded in the facts", () => {
    const text = "The clone is BIALLELIC_FRAME_SHIFT_KO: 97% frameshift alleles, led by a -1 deletion at 62%. The cut hits residue 67 and the stop at residue 84 triggers NMD_TRIGGERED decay. Off-target edits were not measured. Recommendation: PICK_AND_EXPAND.";
    expect(v.verifyOutput(facts, text)).toEqual({ safe: true, issues: [] });
  });

  it("rejects invented numbers, positions, calls and unmeasured claims", () => {
    const text = "About 88% of alleles are frameshifts, cutting residue 120. Genotype HETEROZYGOUS_KO_WT. No off-target edits occurred in this clone.";
    const r = v.verifyOutput(facts, text);
    expect(r.safe).toBe(false);
    expect(r.issues).toEqual([
      "88% is not in the assessment",
      '"residue 120" cites a position that is not in the assessment',
      "HETEROZYGOUS_KO_WT is not a call in the assessment",
      'Claims something Sanger data cannot show: "No off-target edits occurred in this clone."',
    ]);
  });
});

describe("RescueProtocolCompiler", () => {
  const c = new RescueProtocolCompiler();
  it("returns steps per failure mode and nothing for a pass", () => {
    expect(c.compileProtocol({ failure_mode: "NONE", qc_status: "PASS" })).toBeNull();
    const p = c.compileProtocol({ failure_mode: "PRIMER_DIMER_SLIPPAGE", qc_status: "WARN_MARGINAL_QUALITY" });
    expect(p?.redesign_primers).toBe(true);
    expect(p?.steps.length).toBeGreaterThan(1);
  });
});

describe("StructureEvidenceGate", () => {
  // 200 residues: disordered 1-20, folded core 21-180, disordered tail
  const plddt = Array.from({ length: 200 }, (_, i) => (i < 20 || i >= 180 ? 35 : 92));
  const allele = (a: Partial<StructureAllele>): StructureAllele => ({
    shift: -1, label: "-1", frequency: 0.5, frameshift: true, cut_residue: 100, ptc_residue: 110, nmd_status: "NMD_TRIGGERED", ...a,
  });
  const gate = new StructureEvidenceGate();
  const codes = (r: ReturnType<StructureEvidenceGate["assess"]>) => r.notes.map((n) => n.code);

  it("flags a cut in a disordered region", () => {
    const r = gate.assess(plddt, [allele({ cut_residue: 10, ptc_residue: 15 })]);
    expect(r.cut_residue_plddt).toBe(35);
    expect(codes(r)).toContain("CUT_IN_DISORDER");
  });

  it("warns when a truncated protein escapes NMD with most of the folded core", () => {
    const r = gate.assess(plddt, [allele({ cut_residue: 170, ptc_residue: 175, nmd_status: "NMD_ESCAPE" })]);
    expect(r.folded_core_retained).toBeCloseTo(154 / 160, 3);
    expect(r.notes).toMatchObject([{ level: "warning", code: "FOLDED_CORE_RETAINED" }]);
    expect(r.notes[0].message).toContain("keeps 96% of the confidently folded residues (stop at residue 175)");
  });

  it("notes when an early stop removes the folded core, and ignores minor alleles", () => {
    const r = gate.assess(plddt, [
      allele({ shift: 2, label: "+2", frequency: 0.05, cut_residue: 25, ptc_residue: 170, nmd_status: "NMD_ESCAPE" }),
      allele({ cut_residue: 25, ptc_residue: 30 }),
    ]);
    expect(r.notes).toMatchObject([{ level: "info", code: "FOLDED_CORE_LOST" }]);
    expect(r.notes[0].message).toContain("before 94%");
  });

  it("notes an in-frame change in a well-folded region and stays quiet without a model", () => {
    expect(codes(gate.assess(plddt, [allele({ shift: -3, label: "-3", frameshift: false, ptc_residue: null, nmd_status: "NO_PTC_IN_FRAME" })]))).toEqual(["IN_FRAME_CORE_CHANGE"]);
    expect(gate.assess([], [allele({})])).toEqual({ cut_residue_plddt: null, folded_core_retained: null, notes: [] });
  });
});

describe("PairedReadConcordanceGate", () => {
  const gate = new PairedReadConcordanceGate();
  const fit = (indel_efficiencies: Record<string, number>, r_squared: number | null = 0.9) => ({ r_squared, indel_efficiencies });

  it("accepts reads that tell the same story", () => {
    const r = gate.compare(fit({ "-1": 0.5, "+1": 0.45, "0": 0.05 }), fit({ "-1": 0.42, "+1": 0.5, "0": 0.08 }));
    expect(r.agree).toBe(true);
    expect(r.issues).toMatchObject([{ level: "info", code: "PAIRED_CONCORDANT" }]);
    expect(r.forward.frameshift).toBeCloseTo(0.95);
  });

  it("flags an allele one read misses", () => {
    const r = gate.compare(fit({ "-1": 0.52, "0": 0.48 }), fit({ "-1": 0.18, "0": 0.82 }));
    expect(r.agree).toBe(false);
    expect(r.issues[0]).toMatchObject({ level: "warning", code: "PAIRED_DISCORDANT" });
    expect(r.issues[0].message).toContain("the -1 allele (52% forward, 18% reverse)");
  });

  it("does not compare a read that fits poorly", () => {
    const r = gate.compare(fit({ "-1": 1 }), fit({ "0": 1 }, 0.3));
    expect(r.agree).toBeNull();
    expect(r.issues[0].code).toBe("PAIRED_FIT_POOR");
  });
});

describe("CellLineGate", () => {
  const base = {
    query: "HAP1", name: "HAP1", problematic: null, depmap: "profiled" as const, gene: "ELANE",
    gene_effect: -0.02, common_essential: false, locus_copies: 1, loh: false, genome_loh_fraction: 0.05, copies_source: "DepMap" as const,
  };
  const codes = (e: Partial<typeof base> & Record<string, unknown>) => new CellLineGate().check({ ...base, ...e } as never).map((i) => i.code);

  it("reports the copies at the cut and whether the gene is a dependency", () => {
    const issues = new CellLineGate().check(base);
    expect(issues.map((i) => i.message)).toEqual([
      "The cut site has 1 copy in HAP1 (DepMap); TracePulse expects up to 1 allele per clone",
      "ELANE is not a dependency in HAP1 (DepMap gene effect −0.02)",
    ]);
    expect(codes({ locus_copies: 2 })).toEqual(["NOT_A_DEPENDENCY"]); // 2 copies is the default, nothing to say
    expect(codes({ locus_copies: 0.1 })).toContain("LOCUS_DELETED");
  });

  it("warns about essential genes, problematic and unknown lines", () => {
    expect(codes({ gene_effect: -1.2 })).toContain("LINE_DEPENDENCY");
    expect(codes({ common_essential: true, gene_effect: -1.5 })).toEqual(["LOCUS_COPIES", "COMMON_ESSENTIAL"]);
    const flagged = new CellLineGate().check({ ...base, problematic: "Contaminated. Shown to be a HeLa derivative (PubMed=4864103; PubMed=5641128). Originally thought to be liver." });
    expect(flagged[0].message).toBe("Cellosaurus flags HAP1 as problematic: Contaminated. Shown to be a HeLa derivative.");
    expect(codes({ name: null, depmap: "not_profiled", gene_effect: null, locus_copies: null })).toEqual(["UNKNOWN_CELL_LINE"]);
    expect(codes({ name: null, lookup_failed: true, depmap: "not_profiled", gene_effect: null, locus_copies: null })).toEqual(["CELL_LINE_UNCHECKED"]);
  });

  it("says when DepMap cannot help and honours a copy number set by hand", () => {
    const none = { depmap: "not_profiled", gene_effect: null, locus_copies: null, copies_source: null };
    expect(codes({ ...none, name: "HEK293" })).toEqual(["NOT_IN_DEPMAP"]);
    expect(codes({ ...none, depmap: "not_installed" })).toEqual(["DEPMAP_NOT_INSTALLED"]);
    expect(codes({ ...none, depmap: "not_applicable" })).toEqual(["DEPMAP_HUMAN_ONLY"]);
    expect(codes({ ...none, depmap: "not_applicable", locus_copies: 3, copies_source: "user" })).toEqual(["LOCUS_COPIES"]);
    expect(codes({ ...none, locus_copies: 3, copies_source: "user" })).toEqual(["LOCUS_COPIES"]);
    const cn = (locus_copies: number, copies_source: "DepMap" | "user", genome_loh_fraction = 0.05) => CellLineGate.copiesForGenotype({ locus_copies, copies_source, genome_loh_fraction });
    expect(cn(2.9, "DepMap")).toBe(3);
    expect(cn(0, "DepMap")).toBeNull();
    expect(cn(3, "user", 0.83)).toBe(3);
  });

  it("does not count copies at an amplified locus and says when there is no segment", () => {
    expect(codes({ locus_copies: 20.1 })).toContain("AMPLIFIED_LOCUS");
    expect(CellLineGate.copiesForGenotype({ locus_copies: 20.1, copies_source: "DepMap", genome_loh_fraction: 0.06 })).toBeNull();
    expect(codes({ locus_copies: null, copies_source: null, loh: null })).toEqual(["NO_COPY_NUMBER", "NOT_A_DEPENDENCY"]);
  });

  it("does not trust a whole-genome LOH profile such as HAP1's", () => {
    const hap1 = { locus_copies: 3, loh: true, genome_loh_fraction: 0.83 };
    expect(codes(hap1)).toContain("UNRELIABLE_COPY_NUMBER");
    expect(codes(hap1)).not.toContain("LOCUS_COPIES");
    expect(CellLineGate.copiesForGenotype({ ...hap1, copies_source: "DepMap" })).toBeNull();
  });
});
