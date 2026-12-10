import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, createDeps } from "../src/app.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { buildMultipart } from "../src/multipart.js";
import type { AnalysisRecord } from "../src/contract.js";

const FIX = path.join(REPO_ROOT, "tests/fixtures");
const WT = readFileSync(path.join(FIX, "elane/M1_knockout_exon2/M1_01_WT_control.ab1"));
const ED = readFileSync(path.join(FIX, "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"));
const GUIDE = "CTGCGCGGAGGCCACTTCTG";
const WT_EXON5 = readFileSync(path.join(FIX, "elane/M5_hdr_G214R/M5_01_WT_control.ab1"));
const ED_EXON5 = readFileSync(path.join(FIX, "elane/M5_hdr_G214R/M5_04_knockin_with_indel.ab1"));
const GUIDE_EXON5 = "GTCTGCAACGGGCTAATCCA";
// pegRNA 3' extension (RTT + 13 nt PBS) encoding one substitution 2 nt past the nick
const PEG_EXTENSION = "CAGGGTGGCGCCGAAGAAGTGGCCTCCGC";

let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "tp-server-"));
  app = await buildApp(createDeps(loadConfig({ dataDir, offline: true })));
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(fields: Record<string, string>, files: { field: string; filename: string; content: Buffer }[]) {
  const { payload, headers } = buildMultipart({ sample_source: "CLONE", ...fields }, files);
  return app.inject({ method: "POST", url: "/api/analyses", payload, headers });
}

describe("API", () => {
  it("health", async () => {
    expect((await app.inject("/api/health")).json()).toEqual({ ok: true });
  });

  it("suggests no gene names in offline mode", async () => {
    expect((await app.inject("/api/genes/suggest?q=CD3&species=homo_sapiens")).json()).toEqual({ suggestions: [] });
  });

  it("rejects non-ab1 upload", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "notes.txt", content: Buffer.from("hello") },
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("NOT_AB1");
    expect(res.json().error.message).toContain("notes.txt");
  });

  it("requires a guide", async () => {
    const res = await post({ mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("MISSING_FIELD");
  });

  it("returns 422 for a guide absent from the reference", async () => {
    const res = await post({ guide: "ACGTACGTACGTACGTACGT", mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("GUIDE_NOT_FOUND");
  });

  it("rejects donor without homology", async () => {
    const res = await post({ guide: GUIDE, mode: "HDR", donor: "ACGT".repeat(20) }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("DONOR_INVALID");
  });

  it("lists the species a target can come from", async () => {
    const species = (await app.inject("/api/species")).json();
    expect(species.map((x: { id: string }) => x.id)).toEqual(["homo_sapiens", "mus_musculus", "rattus_norvegicus", "danio_rerio"]);
  });

  it("does not resolve a mouse target to the bundled human gene", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", target: "ELANE", species: "mus_musculus" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(201);
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${res.json().id}`)).json();
    expect(record.target).toMatchObject({ status: "UNRESOLVED", species: "mus_musculus" });
  });

  it("runs a knockout analysis with a ELANE target end to end", async () => {
    const res = await post({ name: "ELANE test", guide: GUIDE, mode: "KNOCKOUT", target: "ELANE" }, [
      { field: "reference", filename: "M1_01_WT_control.ab1", content: WT },
      { field: "samples", filename: "M1_04_compound_het_del1_ins1.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${id}`)).json();
    expect(record.name).toBe("ELANE test");
    expect(record.target?.uniprot_accession).toBe("P08246");
    expect(record.target?.species).toBe("homo_sapiens");
    expect(record.software?.version).toMatch(/^2\.0\.\d+$/); // the version that made it, for the report
    const s = record.samples[0];
    expect(s.error).toBeNull();
    expect(s.qc?.qc_status).toBe("PASS");
    expect(s.biology?.cut_site_cdna).toBe(188);
    expect(s.biology?.knockout).not.toBeNull();

    const list = (await app.inject("/api/analyses")).json();
    expect(list[0].id).toBe(id);
    const trace = (await app.inject(`/api/analyses/${id}/traces/${encodeURIComponent(s.trace_file!)}`)).json();
    expect(Object.keys(trace.channels).sort()).toEqual(["A", "C", "G", "T"]);
  });

  it("serves the files an analysis was run with, so it can be run again", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", uniprot: "P08246" }, [
      { field: "reference", filename: "M1_01_WT_control.ab1", content: WT },
      { field: "samples", filename: "M1_04_compound_het_del1_ins1.ab1", content: ED },
    ]);
    const { id } = res.json();
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${id}`)).json();
    expect(record.settings.uniprot).toBe("P08246");
    const inputs = (await app.inject(`/api/analyses/${id}/inputs`)).json();
    expect(inputs.map((i: { role: string; file_name: string }) => [i.role, i.file_name])).toEqual([
      ["reference", "M1_01_WT_control.ab1"],
      ["sample", "M1_04_compound_het_del1_ins1.ab1"],
    ]);
    const file = await app.inject(`/api/analyses/${id}/inputs/${encodeURIComponent(inputs[1].name)}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(ED)).toBe(true);
    // Only the files the analysis lists can be read
    expect((await app.inject(`/api/analyses/${id}/inputs/${encodeURIComponent("../record.json")}`)).statusCode).toBe(404);
    expect((await app.inject(`/api/analyses/${id}/inputs/core.json`)).statusCode).toBe(404);
  });

  it("asks whether the reads come from a clone or a pool", async () => {
    const files = [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ];
    const missing = await post({ guide: GUIDE, mode: "KNOCKOUT", sample_source: "" }, files);
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.message).toContain("sample_source");
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", sample_source: "POOL" }, files);
    expect(res.statusCode).toBe(201);
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${res.json().id}`)).json();
    expect(record.settings.sample_source).toBe("POOL");
    expect(record.samples[0].qc?.clone_action).toBe("NOT_APPLICABLE");
  });

  it("checks a guide against an uploaded reference", async () => {
    const up = buildMultipart({}, [{ field: "file", filename: "wt.ab1", content: WT }]);
    const { token } = (await app.inject({ method: "POST", url: "/api/uploads/reference", payload: up.payload, headers: up.headers })).json();
    const ok = await app.inject({ method: "POST", url: "/api/checks/guide", payload: { token, guide: GUIDE + "GGG" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().guide_hit).toMatchObject({ strand: "+", cut_index: 170, pam_stripped: true });
    expect(ok.json().reference.base_calls).toBeUndefined();
    const design = (mode: string, extra: Record<string, unknown> = {}) =>
      app.inject({ method: "POST", url: "/api/checks/design", payload: { token, guide: GUIDE, mode, ...extra } });
    const ko = await design("KNOCKOUT");
    expect(ko.statusCode).toBe(200);
    expect(ko.json()).toEqual({ issues: [] });
    expect((await design("BASE_EDITING", { editor: "CBE", window_start: 1, window_end: 20 })).json().issues).toMatchObject([{ code: "BYSTANDER_BASES" }]);
    expect((await design("BASE_EDITING", { editor: "ABE", window_start: 1, window_end: 1 })).json().issues).toMatchObject([{ level: "error", code: "NO_TARGET_BASE" }]);
    expect((await design("HDR", { donor: "ACGT".repeat(20) })).json()).toEqual({ issues: [] }); // rejected donor: guide checked alone
    const bad = await app.inject({ method: "POST", url: "/api/checks/guide", payload: { token: "nope", guide: GUIDE } });
    expect(bad.statusCode).toBe(404);
    const donor = await app.inject({ method: "POST", url: "/api/checks/donor", payload: { token, donor: "ACGT".repeat(20) } });
    expect(donor.statusCode).toBe(422);
  });

  it("checks a pegRNA extension and runs a prime editing analysis", async () => {
    const up = buildMultipart({}, [{ field: "file", filename: "wt.ab1", content: WT }]);
    const { token } = (await app.inject({ method: "POST", url: "/api/uploads/reference", payload: up.payload, headers: up.headers })).json();
    const ok = await app.inject({ method: "POST", url: "/api/checks/pegrna", payload: { token, guide: GUIDE, extension: PEG_EXTENSION } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().peg_design).toMatchObject({ pbs_length: 13 });
    expect(ok.json().peg_design.edit.intended_edits).toHaveLength(1);
    const bad = await app.inject({ method: "POST", url: "/api/checks/pegrna", payload: { token, guide: GUIDE, extension: "ACGT".repeat(6) } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.code).toBe("PEGRNA_INVALID");

    const missing = await post({ guide: GUIDE, mode: "PRIME_EDITING" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(missing.statusCode).toBe(400);

    const res = await post({ guide: GUIDE, mode: "PRIME_EDITING", pegrna_extension: PEG_EXTENSION }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(201);
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${res.json().id}`)).json();
    expect(record.mode).toBe("PRIME_EDITING");
    expect(record.settings.pegrna_extension).toBe(PEG_EXTENSION);
    expect(record.core.peg_design?.pbs_length).toBe(13);
    const s = record.samples[0];
    expect(s.metric_state?.prime_edit_efficiency).toBeLessThan(0.1);
    expect(s.hdr?.indel_fraction).toBeGreaterThan(0.6);
    expect(s.qc?.genotype_classification).not.toMatch(/^PRIME_EDITED/);
  });

  it("returns 422 when the second guide is absent", async () => {
    const res = await post({ guide: GUIDE, guide2: "ACGTACGTACGTACGTACGT", mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("Second guide");
  });

  it("rejects a reverse reference that reads in the forward direction", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "reference_reverse", filename: "wt_R.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("REVERSE_REFERENCE_INVALID");
  });

  it("designs rescue primers around the cut of an analysis", async () => {
    // Exon 2 is too GC-rich for Primer3, so this uses the panel's exon 5 reads
    const res = await post({ guide: GUIDE_EXON5, mode: "KNOCKOUT" }, [
      { field: "reference", filename: "wt.ab1", content: WT_EXON5 },
      { field: "samples", filename: "ed.ab1", content: ED_EXON5 },
    ]);
    const primers = await app.inject(`/api/analyses/${res.json().id}/primers`);
    expect(primers.statusCode).toBe(200);
    const pairs = primers.json().primer_pairs;
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs[0].cut_distance_forward).toBeGreaterThanOrEqual(45);
    expect(pairs[0].forward.sequence).toMatch(/^[ACGT]{18,25}$/);
  });

  it("writes a grounded assessment for a sample that passed the gate", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", target: "ELANE" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    const id = res.json().id;
    const offline = await app.inject({ method: "POST", url: `/api/analyses/${id}/samples/s1/assessment` });
    expect(offline.statusCode).toBe(503);

    const deps = createDeps(loadConfig({ dataDir, offline: true }));
    const writeAssessment = vi.fn(async () => ({ text: "The clone is a knockout with 73% frameshift alleles and more text here.", model: "claude-opus-5", stop_reason: "end_turn" }));
    const online = await buildApp({ ...deps, config: { ...deps.config, offline: false }, llm: { writeAssessment } as unknown as typeof deps.llm });
    const r = await online.inject({ method: "POST", url: `/api/analyses/${id}/samples/s1/assessment` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ model: "claude-opus-5", grounded: false, issues: ["73% is not in the assessment"] });
    const prompt = (writeAssessment.mock.calls[0] as unknown as [{ user: string }])[0];
    expect(prompt.user).toContain("<assessment>");
    const record: AnalysisRecord = (await online.inject(`/api/analyses/${id}`)).json();
    expect(record.samples[0].assessment?.grounded).toBe(false);
    await online.close();

    // With a predicted structure, the rule engine's structure evidence joins the facts the model is given
    const plddt = Array(400).fill(35);
    const structures = { getAlphaFoldStructure: vi.fn(async () => ({ id: "AF-P08246-F1", source: "AlphaFold", model_url: "x", pdb_data: null, plddt, mean_plddt: 35 })) };
    const withModel = await buildApp({ ...deps, config: { ...deps.config, offline: false }, structures: structures as unknown as typeof deps.structures, llm: { writeAssessment } as unknown as typeof deps.llm });
    await withModel.inject({ method: "POST", url: `/api/analyses/${id}/samples/s1/assessment` });
    const facts = (writeAssessment.mock.calls.at(-1) as unknown as [{ facts: { structure: { cut_residue_plddt: number; rule_notes: string[] } } }])[0].facts;
    expect(facts.structure.cut_residue_plddt).toBe(35);
    expect(facts.structure.rule_notes.some((n) => n.includes("predicts disorder"))).toBe(true);
    await withModel.close();
  });

  it("judges genotypes against the copies of the locus set on the form", async () => {
    const files = [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ];
    const bad = await post({ guide: GUIDE, mode: "KNOCKOUT", locus_copies: "0" }, files);
    expect(bad.statusCode).toBe(400);
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", locus_copies: "1" }, files);
    const record: AnalysisRecord = (await app.inject(`/api/analyses/${res.json().id}`)).json();
    expect(record.settings.locus_copies).toBe(1);
    // The ELANE clone carries many alleles, which one copy cannot hold
    expect(record.samples[0].qc?.genotype_classification).toBe("POLYCLONAL_MOSAIC");
    expect(record.samples[0].qc?.reasons.join(" ")).toContain("the locus has 1 copy in this cell line");
  });

  it("returns 404 for unknown analyses", async () => {
    expect((await app.inject("/api/analyses/zzz-unknown")).statusCode).toBe(404);
  });

  it("serves sequence context for a ELANE sample", async () => {
    const res = await post({ guide: GUIDE, mode: "KNOCKOUT", target: "ELANE" }, [
      { field: "reference", filename: "wt.ab1", content: WT },
      { field: "samples", filename: "ed.ab1", content: ED },
    ]);
    const id = res.json().id;
    const ctx = (await app.inject(`/api/analyses/${id}/sequence?sample=s1&protein=ensembl`)).json();
    expect(ctx.amplicon.features.map((f: any) => f.kind)).toEqual(expect.arrayContaining(["guide", "pam", "cut"]));
    expect(ctx.transcript.features.some((f: any) => f.kind === "exon")).toBe(true);
    expect(ctx.transcript.features.find((f: any) => f.kind === "cut").start).toBe(187);
    expect(ctx.protein.sequence.length).toBeGreaterThan(200);
    const structures = (await app.inject(`/api/analyses/${id}/structures`)).json();
    expect(structures).toEqual({ uniprot: "P08246", structures: [], predicted: null }); // offline
    const allele = (await app.inject(`/api/analyses/${id}/structures/allele?sample=s1`)).json();
    expect(allele.model).toBeNull();
    expect(allele.message).toMatch(/offline|No edited allele/);
    expect((await app.inject(`/api/analyses/${id}/structures/allele?sample=nope`)).statusCode).toBe(404);
  });

});
