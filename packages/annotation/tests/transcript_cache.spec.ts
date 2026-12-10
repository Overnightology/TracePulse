/**
 * A transcript fetched once is reused. Ensembl takes tens of seconds to serve a
 * transcript span and is sometimes unreachable; losing it silently costs the genome
 * mapping, the codon consequences and the known-variant lookup that depend on it.
 */

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EnsemblClient } from "../src/ensembl.js";
import type { TranscriptStructure } from "../src/types.js";

const UNREACHABLE = "http://127.0.0.1:9/dead";

const transcript = (id = "ENST00000263621"): TranscriptStructure =>
  ({
    transcript_id: id,
    gene_id: "ENSG00000197561",
    gene_symbol: "ELANE",
    species: "homo_sapiens",
    chromosome: "19",
    strand: 1,
    cdna_length: 909,
    cds_start: 1,
    cds_end: 804,
    cds_length: 804,
    protein_length: 267,
    exons: [],
    exon_junctions_cdna: [],
    last_exon_junction_cdna: null,
    cdna_sequence: "ATG",
    genomic_sequence: "ATGGGG",
    genomic_start: 852303,
    genomic_end: 856243,
    protein_sequence: "M",
  }) as unknown as TranscriptStructure;

function cacheDirWith(key: string, cachedAt: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tp-transcripts-"));
  writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ cached_at: cachedAt, transcript: transcript() }));
  return dir;
}

describe("the transcript cache", () => {
  it("serves a stored transcript without going to Ensembl", async () => {
    const dir = cacheDirWith("elane", new Date().toISOString());
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    const t = await client.getTranscriptStructure("ELANE");
    expect(t.transcript_id).toBe("ENST00000263621");
    expect(t.genomic_sequence).toBe("ATGGGG");
  });

  it("matches the key whatever its case or spacing", async () => {
    const dir = cacheDirWith("elane", new Date().toISOString());
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    expect((await client.getTranscriptStructure("  elane ")).gene_symbol).toBe("ELANE");
  });

  it("falls back to an old copy rather than failing when Ensembl cannot be reached", async () => {
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
    const dir = cacheDirWith("elane", old);
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    expect((await client.getTranscriptStructure("ELANE")).transcript_id).toBe("ENST00000263621");
  });

  it("uses a stored transcript in offline mode, where there is no fixture for the gene", async () => {
    const dir = cacheDirWith("elane", new Date().toISOString());
    const client = new EnsemblClient({ cacheDir: dir, forceOffline: true });
    expect((await client.getTranscriptStructure("ELANE")).gene_symbol).toBe("ELANE");
  });

  // A gene with no bundled fixture, so only the cache or Ensembl can answer for it
  const OTHER_GENE = "TP53";

  it("still fails clearly when nothing is stored and Ensembl cannot be reached", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tp-transcripts-"));
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    await expect(client.getTranscriptStructure(OTHER_GENE)).rejects.toThrow(/could not be retrieved/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("ignores a corrupt cache file and does not crash on it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tp-transcripts-"));
    writeFileSync(path.join(dir, "tp53.json"), "{ not json");
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    await expect(client.getTranscriptStructure(OTHER_GENE)).rejects.toThrow(/could not be retrieved/);
  });

  it("keeps the bundled ELANE fixture working with no cache directory", async () => {
    const client = new EnsemblClient({ forceOffline: true });
    expect((await client.getTranscriptStructure("ELANE")).gene_symbol).toBe("ELANE");
  });

  it("writes nothing outside the cache directory it was given", async () => {
    const dir = cacheDirWith("elane", new Date().toISOString());
    const before = readdirSync(dir);
    await new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 }).getTranscriptStructure("ELANE");
    expect(readdirSync(dir)).toEqual(before);
    expect(JSON.parse(readFileSync(path.join(dir, "elane.json"), "utf-8")).transcript.gene_symbol).toBe("ELANE");
  });

  it("stores a non-human gene under its species, apart from the human gene of that name", async () => {
    const dir = cacheDirWith("elane", new Date().toISOString()); // a human ELANE stored by an earlier version
    const client = new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 });
    expect((await client.getTranscriptStructure("ELANE")).gene_symbol).toBe("ELANE");
    await expect(client.getTranscriptStructure("elane", "danio_rerio")).rejects.toThrow(/could not be retrieved/);
    writeFileSync(
      path.join(dir, "danio_rerio__elane.json"),
      JSON.stringify({ cached_at: new Date().toISOString(), transcript: { ...transcript("ENSDART00000000001"), species: "danio_rerio" } })
    );
    const fish = await new EnsemblClient({ cacheDir: dir, baseUrl: UNREACHABLE, timeoutMs: 200 }).getTranscriptStructure("elane", "danio_rerio");
    expect(fish.transcript_id).toBe("ENSDART00000000001");
  });
});
