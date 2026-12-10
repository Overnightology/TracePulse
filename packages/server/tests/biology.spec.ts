import { describe, expect, it, vi } from "vitest";
import { buildRecordSamples } from "../src/biology.js";
import type { AnalysisCore, AnalysisSettings, CoreSample } from "../src/contract.js";

const knockoutState = {
  sample_id: "s1",
  mean_phred_score: 40,
  min_phred_in_window: 34,
  signal_to_noise_ratio: 30,
  peak_spacing_stdev: 1.5,
  uncalled_secondary_peaks_ratio: 0.1,
  deconvolution_r_squared: 0.95,
  predicted_indel_efficiencies: { "-1": 0.5, "+1": 0.47, "0": 0.03 },
  editing_mode: "KNOCKOUT",
};
const fit = (indel_efficiencies: Record<string, number>) => ({ r_squared: 0.93, indel_efficiencies });
const pairedSample = (reverse: Record<string, number>) =>
  ({
    sample_id: "s1", file_name: "clone1_F.ab1", error: null, metric_state: knockoutState,
    paired_read: {
      file_name: "clone1_R.ab1", trace_file: "t", seq_offset: 0, cut_index_edited: 1, cut_index_reference: 1,
      forward_fit: fit({ "-1": 0.5, "+1": 0.47, "0": 0.03 }),
      reverse_fit: fit(reverse),
    },
  }) as unknown as CoreSample;
const settings = { sample_source: "CLONE" } as AnalysisSettings;
const run = (sample: CoreSample) =>
  buildRecordSamples({ samples: [sample] } as unknown as AnalysisCore, settings, null, null, {} as never).then((s) => s[0]);

describe("paired read agreement", () => {
  it("keeps a pick when the forward and reverse reads agree", async () => {
    const s = await run(pairedSample({ "-1": 0.46, "+1": 0.5, "0": 0.04 }));
    expect(s.qc?.clone_action).toBe("PICK_AND_EXPAND");
    expect(s.paired_concordance?.agree).toBe(true);
  });

  it("downgrades a pick to re-sequence when the reads disagree", async () => {
    const s = await run(pairedSample({ "-1": 0.5, "0": 0.5 }));
    expect(s.paired_concordance?.agree).toBe(false);
    expect(s.qc?.clone_action).toBe("RE_SEQUENCE");
    expect(s.qc?.reasons.at(-1)).toMatch(/^\[paired_reads\] The forward and reverse reads disagree on the .* allele \(\d+% forward, \d+% reverse\)/);
  });
});

describe("cut region", () => {
  // Mini gene: exon 1 (30 nt), intron (40 nt), exon 2 (60 nt), placed at the ELANE start site
  const GENOMIC =
    "GGGATGCAGCTGGCCAAGAGCTACGTGCTC" + "GTAAGTCCTTTACGGTCAACTGGATCCATTTGCTCTCCAG" + "TTCGAGAAGCCTGGACGTCGACCTGCAGTAAGCGGCCGCATTAGGACTTCAACGGCCTTA";
  const UPSTREAM = "CATCGATTACAGGCTTAGCCAGTTACCGAGCTTAGCAATGCGTCTAGGACCTTGACCATGGTCAGGTACCAGTCAGTACC"; // 80 nt before the start site
  const transcript = (strand: 1 | -1) =>
    ({
      transcript_id: "ENSTMINI", species: "homo_sapiens", chromosome: "19", strand,
      genomic_start: 852303, genomic_end: 852432, cds_start: 4, cds_end: 60,
      exons: [
        { exon_number: 1, exon_id: "E1", cdna_start: 1, cdna_end: 30, length: 30, genomic_offset_start: 0, genomic_offset_end: 30 },
        { exon_number: 2, exon_id: "E2", cdna_start: 31, cdna_end: 90, length: 60, genomic_offset_start: 70, genomic_offset_end: 130 },
      ],
      genomic_sequence: GENOMIC,
    }) as never;
  // The read covers the promoter and the first exon; the guide cuts 60 bp before the start site
  const core = (cut_index: number) =>
    ({
      mode: "KNOCKOUT",
      reference: { base_calls: UPSTREAM + GENOMIC },
      guide_hit: { cut_index, guide: "GCTTAGCCAGTTACCGAGCT" },
      samples: [{ sample_id: "s1", file_name: "s1.ab1", error: null, metric_state: knockoutState }],
    }) as unknown as AnalysisCore;
  const target = { status: "RESOLVED", transcript_id: "ENSTMINI", uniprot_accession: null } as never;
  const promoterFeature = { id: "ENSR19_TEST", type: "promoter", start: 852200, end: 852300 };

  it("names a cut upstream of the start site as promoter, with what Ensembl annotates there", async () => {
    const featuresAt = vi.fn(async () => [promoterFeature]);
    const [s] = await buildRecordSamples(core(20), settings, target, transcript(1), { regulation: { featuresAt } } as never);
    expect(s.biology?.cut_location).toBe("PROMOTER");
    expect(s.biology?.cut_site_cdna).toBeNull();
    expect(s.biology?.cut_region).toEqual({
      kind: "PROMOTER", chromosome: "19", position: 852243, distance_to_transcript: 60, regulatory_features: [promoterFeature],
    });
    expect(featuresAt).toHaveBeenCalledWith("19", 852243, "homo_sapiens");
    expect(s.biology?.notes[0]).toBe("Cut site is 60 bp upstream of the transcription start site, in the promoter region");
  });

  it("counts upstream from the higher coordinate on the minus strand", async () => {
    const [s] = await buildRecordSamples(core(20), settings, target, transcript(-1), {} as never);
    expect(s.biology?.cut_region).toMatchObject({ kind: "PROMOTER", position: 852492, regulatory_features: null });
  });

  it("still calls a cut between exons intronic", async () => {
    const [s] = await buildRecordSamples(core(80 + 45), settings, target, transcript(1), {} as never);
    expect(s.biology?.cut_location).toBe("INTRONIC");
    expect(s.biology?.cut_region?.distance_to_transcript).toBeNull();
  });

  it("says so when the regulatory lookup fails, and keeps the region", async () => {
    const featuresAt = vi.fn(async () => { throw new Error("HTTP 503"); });
    const [s] = await buildRecordSamples(core(20), settings, target, transcript(1), { regulation: { featuresAt } } as never);
    expect(s.biology?.cut_location).toBe("PROMOTER");
    expect(s.biology?.cut_region?.regulatory_features).toBeNull();
    expect(s.biology?.notes).toContain("Regulatory annotation could not be looked up");
  });
});
