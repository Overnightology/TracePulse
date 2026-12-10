import { afterEach, describe, expect, it, vi } from "vitest";
import { EnsemblClient } from "../src/ensembl.js";

const CDNA = "GGGATGCAGCTGGCCAAGAGCTACGTGCTCTTCGAGAAGCCTGGACGTCGACCTGCAGTAAGCGG";
const CDS = CDNA.slice(3, 60);
const GENOMIC = CDNA.slice(0, 30) + "G".repeat(70) + CDNA.slice(30); // intron = genomic 1035..1104

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

// Transcript on the minus strand spanning genomic 1000..1134; exon2 is genomically first
const lookup = {
  id: "ENST00000999999", display_name: "MINI-201", Parent: "ENSGX", seq_region_name: "19", strand: -1,
  start: 1000, end: 1134, is_canonical: 1,
  Translation: { id: "ENSPX", start: 1005, end: 1131, length: 18 },
  Exon: [
    { id: "E2", start: 1000, end: 1034 },
    { id: "E1", start: 1105, end: 1134 },
  ],
};

describe("EnsemblClient live parsing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("locates the CDS in cDNA and computes genomic exon offsets (minus strand)", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/lookup/id/")) return respond(lookup);
      if (url.includes("type=cdna")) return respond({ seq: CDNA });
      if (url.includes("type=cds")) return respond({ seq: CDS });
      if (url.includes("type=genomic")) return respond({ seq: GENOMIC });
      if (url.includes("type=protein")) return respond({ seq: "MQLAKSYVLFEKPGRRPAV" });
      throw new Error(`unexpected ${url}`);
    }));
    const t = await new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure("ENST00000999999");
    expect(t.cds_start).toBe(4);
    expect(t.cds_end).toBe(60);
    expect(t.exons.map((e) => [e.genomic_offset_start, e.genomic_offset_end])).toEqual([[0, 30], [100, 135]]);
    expect(t.protein_sequence).toBe("MQLAKSYVLFEKPGRRPAV");
    expect(t.translation_id).toBe("ENSPX");
  });

  it("caches live transcripts so repeat lookups do not refetch", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/lookup/id/")) return respond(lookup);
      if (url.includes("type=cdna")) return respond({ seq: CDNA });
      if (url.includes("type=cds")) return respond({ seq: CDS });
      if (url.includes("type=genomic")) return respond({ seq: GENOMIC });
      if (url.includes("type=protein")) return respond({ seq: "MQLAKSYVLFEKPGRRPAV" });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new EnsemblClient({ maxRetries: 0 });
    const first = await client.getTranscriptStructure("ENST00000999999");
    const calls = fetchMock.mock.calls.length;
    expect(await client.getTranscriptStructure("ENST00000999999")).toBe(first);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  const mouseLookup = {
    ...lookup, id: "ENSMUST00000000001", Parent: "ENSMUSG00000000001", species: "mus_musculus",
    Translation: { ...lookup.Translation, id: "ENSMUSP00000000001" },
  };
  const stub = (lookupBody: unknown) => {
    const fn = vi.fn(async (url: string) => {
      if (url.includes("/lookup/")) return respond(lookupBody);
      if (url.includes("type=cdna")) return respond({ seq: CDNA });
      if (url.includes("type=cds")) return respond({ seq: CDS });
      if (url.includes("type=genomic")) return respond({ seq: GENOMIC });
      if (url.includes("type=protein")) return respond({ seq: "MQLAKSYVLFEKPGRRPAV" });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  };
  const lookups = (fn: ReturnType<typeof stub>) => fn.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/lookup/"));

  it("looks a gene symbol up in the species asked for", async () => {
    const fn = stub({ id: "ENSMUSG00000000001", display_name: "Elane", species: "mus_musculus", Transcript: [mouseLookup] });
    const t = await new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure("Elane", "mus_musculus");
    expect(lookups(fn)).toEqual(["https://rest.ensembl.org/lookup/symbol/mus_musculus/Elane?expand=1"]);
    expect(t.species).toBe("mus_musculus");
    expect(t.transcript_id).toBe("ENSMUST00000000001");
  });

  it("looks a stable ID of any species up by ID, and takes the species from Ensembl", async () => {
    for (const id of ["ENSMUST00000000001", "ENSDART00000000001"]) {
      const fn = stub({ ...mouseLookup, id, species: id.startsWith("ENSDAR") ? "danio_rerio" : "mus_musculus" });
      // The species on the form does not matter for an ID: the ID names its own species
      const t = await new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure(id, "homo_sapiens");
      expect(lookups(fn)).toEqual([`https://rest.ensembl.org/lookup/id/${id}?expand=1`]);
      expect(t.species).toBe(id.startsWith("ENSDAR") ? "danio_rerio" : "mus_musculus");
      vi.unstubAllGlobals();
    }
  });

  it("keeps a human and a mouse gene of the same name apart", async () => {
    const client = new EnsemblClient({ maxRetries: 0 });
    stub({ id: "ENSMUSG00000000001", display_name: "Elane", species: "mus_musculus", Transcript: [mouseLookup] });
    const mouse = await client.getTranscriptStructure("ELANE", "mus_musculus");
    expect(mouse.species).toBe("mus_musculus");
    stub({ id: "ENSGX", display_name: "ELANE", species: "homo_sapiens", Transcript: [{ ...lookup, species: "homo_sapiens" }] });
    const human = await client.getTranscriptStructure("ELANE");
    expect(human.transcript_id).toBe("ENST00000999999");
    expect(human.species).toBe("homo_sapiens");
  });

  it("says the gene does not exist in that species, and asks Ensembl only once", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: "No valid lookup found" }), { status: 400 }));
    vi.stubGlobal("fetch", fetch);
    const err = await new EnsemblClient({ maxRetries: 2 }).getTranscriptStructure("elane", "danio_rerio").catch((e) => e);
    expect(err.message).toMatch(/could not be retrieved/);
    expect(err.cause.message).toBe("Ensembl has no zebrafish gene named 'elane'");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("says Ensembl is down when it answers with a server error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    const err = await new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure("Elane", "mus_musculus").catch((e) => e);
    expect(err.cause.message).toMatch(/Ensembl is not answering \(HTTP 503\)/);
  });

  it("does not answer a non-human gene with the bundled human ELANE when Ensembl fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    await expect(new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure("ELANE", "mus_musculus")).rejects.toThrow(/could not be retrieved/);
    expect((await new EnsemblClient({ maxRetries: 0 }).getTranscriptStructure("ELANE")).gene_symbol).toBe("ELANE");
  });

  it("falls back to TrEMBL when a protein has no Swiss-Prot entry", async () => {
    const fn = vi.fn(async (url: string) =>
      respond(url.includes("SWISSPROT") ? [] : [{ primary_id: "Q6NW12", dbname: "Uniprot/SPTREMBL" }])
    );
    vi.stubGlobal("fetch", fn);
    const t = { translation_id: "ENSDARP00000000001" } as never;
    expect(await new EnsemblClient({ maxRetries: 0 }).getUniprotAccession(t)).toBe("Q6NW12");
    expect(fn.mock.calls.map((c) => String(c[0]))).toEqual([
      "https://rest.ensembl.org/xrefs/id/ENSDARP00000000001?external_db=Uniprot/SWISSPROT",
      "https://rest.ensembl.org/xrefs/id/ENSDARP00000000001?external_db=Uniprot/SPTREMBL",
    ]);
  });
});
