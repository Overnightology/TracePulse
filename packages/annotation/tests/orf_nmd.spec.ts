import { describe, expect, it } from "vitest";
import { EnsemblClient } from "../src/ensembl.js";
import { NmdPredictor } from "../src/nmd.js";
import {
  OrfTracker,
  simulateIndelOnCdna,
  translateNucleotides,
} from "../src/orf.js";

describe("Codon translation, ORF tracking and the 50-55 nt NMD rule", () => {
  const ensembl = new EnsemblClient({ forceOffline: true });
  const orfTracker = new OrfTracker();
  const nmdPredictor = new NmdPredictor();

  describe("Codon Translation Utilities", () => {
    it("should translate canonical codons to amino acids", () => {
      expect(translateNucleotides("ATGCCCAAATAG")).toBe("MPK*");
      expect(translateNucleotides("ATG")).toBe("M");
      expect(translateNucleotides("TAA")).toBe("*");
      expect(translateNucleotides("TAG")).toBe("*");
      expect(translateNucleotides("TGA")).toBe("*");
    });

    it("should handle RNA sequences by converting Uracil to Thymine", () => {
      expect(translateNucleotides("AUGCCCAAAUAA")).toBe("MPK*");
    });

    it("should stop translating after the first termination codon", () => {
      expect(translateNucleotides("ATGCCCTAAGGGAAA")).toBe("MP*");
    });
  });

  describe("Indel cDNA Simulation", () => {
    const template = "ACGTACGTACGT";

    it("should simulate a 1bp insertion", () => {
      const res = simulateIndelOnCdna(template, 5, 1, "T");
      expect(res).toBe("ACGT" + "T" + "ACGTACGT");
      expect(res.length).toBe(template.length + 1);
    });

    it("should simulate a 2bp deletion", () => {
      const res = simulateIndelOnCdna(template, 5, -2);
      expect(res).toBe("ACGT" + "GTACGT");
      expect(res.length).toBe(template.length - 2);
    });

    it("should return identical sequence for 0 shift (WT)", () => {
      expect(simulateIndelOnCdna(template, 5, 0)).toBe(template);
    });
  });

  describe("ELANE Indel Allele ORF Tracking & PTC Detection", () => {
    it("should translate unedited WT ELANE as full-length without PTC", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, 0, 1.0);

      expect(outcome.shift).toBe(0);
      expect(outcome.is_frameshift).toBe(false);
      expect(outcome.ptc_detected).toBe(false);
      expect(outcome.ptc_residue_index).toBeNull();
      expect(outcome.nmd_status).toBe("NO_PTC_IN_FRAME");
      expect(outcome.nmd_consequence).toBe("FULL_LENGTH_WILD_TYPE");
      expect(outcome.mutant_protein_sequence.length).toBe(268); // 267 aa + stop
    });

    it("should detect premature termination codon for a +1 bp frameshift in exon 2", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, 1, 0.45);

      expect(outcome.shift).toBe(1);
      expect(outcome.is_frameshift).toBe(true);
      expect(outcome.ptc_detected).toBe(true);
      expect(outcome.ptc_residue_index).toBe(88);
      expect(outcome.ptc_cdna_pos).toBe(288);

      // Distance to last junction (623): 623 - 288 = 335 nt
      expect(outcome.distance_to_last_exon_junction).toBe(335);
      expect(outcome.nmd_status).toBe("NMD_TRIGGERED");
      expect(outcome.nmd_consequence).toBe("MESSENGER_RNA_DEGRADATION");
    });

    it("should detect premature termination codon for a -1 bp frameshift in exon 2", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, -1, 0.40);

      expect(outcome.shift).toBe(-1);
      expect(outcome.is_frameshift).toBe(true);
      expect(outcome.ptc_detected).toBe(true);
      expect(outcome.ptc_residue_index).toBe(59);
      expect(outcome.ptc_cdna_pos).toBe(201);

      // Distance to last junction (623): 623 - 201 = 422 nt
      expect(outcome.distance_to_last_exon_junction).toBe(422);
      expect(outcome.nmd_status).toBe("NMD_TRIGGERED");
      expect(outcome.nmd_consequence).toBe("MESSENGER_RNA_DEGRADATION");
    });

        it("should translate an in-frame -3 deletion", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, -3, 1.0);

      expect(outcome.shift).toBe(-3);
      expect(outcome.is_frameshift).toBe(false);
      expect(outcome.ptc_detected).toBe(false);
      expect(outcome.nmd_status).toBe("NO_PTC_IN_FRAME");
      expect(outcome.mutant_protein_sequence.length).toBe(267);
    });

    it("should translate an in-frame +3 insertion", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, 3, 1.0);

      expect(outcome.shift).toBe(3);
      expect(outcome.is_frameshift).toBe(false);
      expect(outcome.ptc_detected).toBe(false);
      expect(outcome.mutant_protein_sequence.length).toBe(269);
    });

    it("should translate an in-frame -6 deletion", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, -6, 1.0);

      expect(outcome.ptc_detected).toBe(false);
    });

    it("should detect a real PTC created by an in-frame deletion", () => {
      const transcript: any = {
        cdna_sequence: "ATGTATCAAGGGTAA",
        cds_start: 1,
        cds_end: 15,
        last_exon_junction_cdna: 10,
        exons: [{ cdna_start: 1, cdna_end: 5 }, { cdna_start: 6, cdna_end: 15 }]
      };
      
      const outcome = orfTracker.trackIndelAllele(transcript, 5, -3, 1.0);
      expect(outcome.ptc_detected).toBe(true);
      expect(outcome.ptc_residue_index).toBe(2);
    });

    it("should detect premature termination codon for +4 bp frameshift", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcome = orfTracker.trackIndelAllele(transcript, 188, 4, 0.15);

      expect(outcome.shift).toBe(4);
      expect(outcome.is_frameshift).toBe(true);
      expect(outcome.ptc_detected).toBe(true);
      expect(outcome.nmd_status).toBe("NMD_TRIGGERED");
      expect(outcome.nmd_consequence).toBe("MESSENGER_RNA_DEGRADATION");
    });
  });

  describe("50-55 nt Rule Biophysical Edge Cases", () => {
    it("should predict NMD_TRIGGERED when PTC is > 55 nt upstream of last junction", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      // Last junction is at 623.
      // PTC at cDNA 523 -> distance = 100 nt (> 55 nt)
      const pred = nmdPredictor.predictNmdFate(transcript, 523, 1);

      expect(pred.status).toBe("NMD_TRIGGERED");
      expect(pred.consequence).toBe("MESSENGER_RNA_DEGRADATION");
      expect(pred.distance_to_junction).toBe(100);
      expect(pred.confidence).toBeGreaterThanOrEqual(0.95);
      expect(pred.rationale).toContain("exceeding the 50-55 nt threshold");
    });

    it("should predict NMD_ESCAPE when PTC is <= 50 nt upstream of last junction", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      // Last junction is at 623.
      // PTC at cDNA 580 -> distance = 43 nt (<= 50 nt)
      const pred = nmdPredictor.predictNmdFate(transcript, 580, 1);

      expect(pred.status).toBe("NMD_ESCAPE");
      expect(pred.consequence).toBe("TRUNCATED_PROTEIN_EXPRESSED");
      expect(pred.distance_to_junction).toBe(43);
      expect(pred.confidence).toBeGreaterThanOrEqual(0.95);
      expect(pred.rationale).toContain("safety window");
    });

    it("should predict NMD_ESCAPE when PTC is in the terminal exon", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      // Exon 5 starts at 624.
      // PTC at cDNA 700 -> in exon 5 (terminal exon)
      const pred = nmdPredictor.predictNmdFate(transcript, 700, 1);

      expect(pred.status).toBe("NMD_ESCAPE");
      expect(pred.consequence).toBe("TRUNCATED_PROTEIN_EXPRESSED");
      expect(pred.distance_to_junction).toBeLessThan(0);
      expect(pred.confidence).toBe(0.99);
      expect(pred.rule_criterion).toContain("terminal exon");
    });

    it("should handle 50-55 nt transition boundary zone (e.g. 53 nt upstream)", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      // Last junction is 623.
      // PTC at cDNA 570 -> distance = 53 nt (50 < dist <= 55)
      const pred = nmdPredictor.predictNmdFate(transcript, 570, 1);

      expect(pred.status).toBe("NMD_TRIGGERED");
      expect(pred.consequence).toBe("MESSENGER_RNA_DEGRADATION");
      expect(pred.distance_to_junction).toBe(53);
      expect(pred.confidence).toBe(0.85); // Nuanced confidence at transition
      expect(pred.rule_criterion).toContain("transition boundary");
    });
  });

  describe("Indel Mixture Translation", () => {
    it("should translate all alleles in a deconvolution mixture sorted by efficiency", async () => {
      const transcript = await ensembl.getTranscriptStructure("ELANE");
      const outcomes = orfTracker.translateIndelMixture(transcript, 188, {
        "+1": 0.45,
        "-1": 0.40,
        "+4": 0.10,
        "0": 0.05,
      });

      expect(outcomes).toHaveLength(4);
      expect(outcomes[0].shift_str).toBe("+1");
      expect(outcomes[0].efficiency).toBe(0.45);
      expect(outcomes[1].shift_str).toBe("-1");
      expect(outcomes[1].efficiency).toBe(0.40);
      expect(outcomes[2].shift_str).toBe("+4");
      expect(outcomes[3].shift_str).toBe("0");

      const nmdSummary = NmdPredictor.summarizeNmdCall(
        outcomes.filter((o) => o.ptc_detected).map((o) => ({
          prediction: {
            shift: o.shift,
            ptc_cdna_pos: o.ptc_cdna_pos!,
            distance_to_junction: o.distance_to_last_exon_junction!,
            last_junction_cdna: transcript.last_exon_junction_cdna,
            status: o.nmd_status as any,
            consequence: o.nmd_consequence as any,
            rule_criterion: "",
            confidence: 0.98,
            rationale: o.molecular_mechanism,
          },
          efficiency: o.efficiency
        }))
      );

      expect(nmdSummary.dominantStatus).toBe("NMD_TRIGGERED");
      expect(nmdSummary.dominantConsequence).toBe("MESSENGER_RNA_DEGRADATION");
      expect(nmdSummary.certainty).toBe("VERY_HIGH");
    });
  });

  describe("NMD summary weighting and start-proximal escape", () => {
    const makePrediction = (status: "NMD_TRIGGERED" | "NMD_ESCAPE") => ({
      shift: -1,
      ptc_cdna_pos: 500,
      distance_to_junction: 463,
      last_junction_cdna: 963,
      status,
      consequence:
        status === "NMD_TRIGGERED"
          ? ("MESSENGER_RNA_DEGRADATION" as const)
          : ("TRUNCATED_PROTEIN_EXPRESSED" as const),
      rule_criterion: "",
      confidence: 0.98,
      rationale: "",
    });

    it("weights outcomes by allele frequency", () => {
      const summary = NmdPredictor.summarizeNmdCall([
        { prediction: makePrediction("NMD_TRIGGERED"), efficiency: 0.9 },
        { prediction: makePrediction("NMD_ESCAPE"), efficiency: 0.1 },
      ]);
      expect(summary.dominantStatus).toBe("NMD_TRIGGERED");
      expect(summary.certainty).toBe("HIGH");
    });

    it("reports VERY_HIGH only at >= 95% agreement", () => {
      const summary = NmdPredictor.summarizeNmdCall([
        { prediction: makePrediction("NMD_ESCAPE"), efficiency: 0.97 },
        { prediction: makePrediction("NMD_TRIGGERED"), efficiency: 0.03 },
      ]);
      expect(summary.dominantStatus).toBe("NMD_ESCAPE");
      expect(summary.certainty).toBe("VERY_HIGH");
    });

    it("predicts escape for a PTC close to the start codon", async () => {
      const transcript = await new EnsemblClient({ forceOffline: true }).getTranscriptStructure(
        "ENST00000263621"
      );
      const pred = new NmdPredictor().predictNmdFate(transcript, transcript.cds_start + 60, -1);
      expect(pred.status).toBe("NMD_ESCAPE");
      expect(pred.rule_criterion).toContain("start-proximal");
    });
  });
});
