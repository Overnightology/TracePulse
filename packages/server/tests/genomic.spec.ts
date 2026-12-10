import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { GeneTranscripts } from "@tracepulse/annotation";
import { buildApp, createDeps } from "../src/app.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { buildMultipart } from "../src/multipart.js";
import type { AnalysisRecord, SequenceFeature } from "../src/contract.js";

const FIX = path.join(REPO_ROOT, "tests/fixtures");
const WT = readFileSync(path.join(FIX, "elane/M1_knockout_exon2/M1_01_WT_control.ab1"));
const ED = readFileSync(path.join(FIX, "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"));
const GUIDE = "CTGCGCGGAGGCCACTTCTG";
// Exon 2 is too GC-rich for Primer3, so the read-template fallback uses the panel's exon 5 reads
const WT_EXON5 = readFileSync(path.join(FIX, "elane/M5_hdr_G214R/M5_01_WT_control.ab1"));
const ED_EXON5 = readFileSync(path.join(FIX, "elane/M5_hdr_G214R/M5_04_knockin_with_indel.ab1"));
const GUIDE_EXON5 = "GTCTGCAACGGGCTAATCCA";

const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };
const rc = (s: string) => s.split("").reverse().map((c) => COMPLEMENT[c] ?? "N").join("");

/** Deterministic filler with even base content, so Primer3 has somewhere to put primers. */
function filler(n: number, seed: number): string {
  let x = seed;
  let out = "";
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out += "ACGT"[(x >> 16) & 3];
  }
  return out;
}

let app: FastifyInstance;
let dataDir: string;
let span = "";
const SPAN_START = 1_000_001;
// A minus-strand gene: Ensembl serves its span reverse-complemented, so the read sits in it backwards
const gene: GeneTranscripts = { gene_id: "ENSG00000197561", gene_symbol: "ELANE", chromosome: "19", strand: -1, start: 0, end: 0, transcripts: [] };

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "tp-genomic-"));
  const deps = createDeps(loadConfig({ dataDir, offline: true }));
  deps.ensembl.getGeneTranscripts = async () => ({ gene, span, span_start: SPAN_START });
  app = await buildApp(deps);
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function analysis(reads = { guide: GUIDE, wt: WT, ed: ED }): Promise<AnalysisRecord> {
  const { payload, headers } = buildMultipart({ sample_source: "CLONE", guide: reads.guide, mode: "KNOCKOUT", target: "ELANE" }, [
    { field: "reference", filename: "wt.ab1", content: reads.wt },
    { field: "samples", filename: "ed.ab1", content: reads.ed },
  ]);
  const res = await app.inject({ method: "POST", url: "/api/analyses", payload, headers });
  return (await app.inject(`/api/analyses/${res.json().id}`)).json();
}

describe("genomic region", () => {
  it("shows 500 bp of genome each side of the cut, in the gene's orientation", async () => {
    const record = await analysis();
    const read = record.core.reference.base_calls.toUpperCase();
    span = filler(1200, 7) + rc(read) + filler(1200, 11);
    const ctx = (await app.inject(`/api/analyses/${record.id}/sequence?sample=s1`)).json();
    const g = ctx.genomic;
    expect(g.sequence.length).toBe(1000);
    const at = (kind: string) => g.features.find((f: SequenceFeature) => f.kind === kind);
    expect(at("cut").start).toBe(500);
    const guide = at("guide");
    // The guide is on the read's plus strand, and the read runs against the gene, so it reads back here
    expect(record.core.guide_hit.strand).toBe("+");
    expect(guide.strand).toBe(-1);
    expect(g.sequence.slice(guide.start, guide.end)).toBe(rc(GUIDE));
    expect(at("amplicon").label).toBe("Current amplicon");
    // Coordinates count down the chromosome on a minus-strand gene
    const spanEnd = SPAN_START + span.length - 1;
    const cutInSpan = span.indexOf(g.sequence) + 500;
    expect(g.name).toContain(`chr19:${(spanEnd - cutInSpan - 499).toLocaleString("en-US")}–${(spanEnd - cutInSpan + 500).toLocaleString("en-US")}`);
    expect(g.name).toContain("− strand");
  });

  it("designs rescue primers on the genomic region", async () => {
    const record = await analysis();
    const read = record.core.reference.base_calls.toUpperCase();
    span = filler(1200, 7) + rc(read) + filler(1200, 11);
    const ctx = (await app.inject(`/api/analyses/${record.id}/sequence?sample=s1`)).json();
    const res = (await app.inject(`/api/analyses/${record.id}/primers`)).json();
    expect(res.template).toMatchObject({ source: "genomic", length: 1000, note: null, name: ctx.genomic.name });
    const pair = res.primer_pairs[0];
    expect(ctx.genomic.sequence).toContain(pair.forward.sequence);
    expect(ctx.genomic.sequence).toContain(rc(pair.reverse.sequence));
  });

  it("falls back to the reference read when the guide is not in the genome", async () => {
    const record = await analysis({ guide: GUIDE_EXON5, wt: WT_EXON5, ed: ED_EXON5 });
    span = filler(3000, 3);
    const ctx = (await app.inject(`/api/analyses/${record.id}/sequence?sample=s1`)).json();
    expect(ctx.genomic).toBeNull();
    expect(ctx.notes).toContain("The guide does not match the ELANE genomic sequence exactly once");
    const res = (await app.inject(`/api/analyses/${record.id}/primers`)).json();
    expect(res.template.source).toBe("read");
    expect(res.template.note).toBe("The guide does not match the ELANE genomic sequence exactly once");
  });
});
