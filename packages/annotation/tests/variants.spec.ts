import { afterEach, describe, expect, it, vi } from "vitest";
import { readIndexToChromosome } from "../src/genome_map.js";
import { parseClinVarSummary, parseOverlapVariants, VariantClient } from "../src/variants.js";
import type { TranscriptStructure } from "../src/types.js";

afterEach(() => vi.unstubAllGlobals());

const overlap = [
  { id: "rs121912345", source: "dbSNP", start: 51225100, end: 51225100, alleles: ["C", "T"], clinical_significance: ["pathogenic"], feature_type: "variation" },
  { id: "rs999", start: 51225100, end: 51225100, alleles: ["C", "G"] },
  { start: 1 },
];

const clinvar = {
  result: {
    uids: ["12345"],
    "12345": {
      title: "NM_001972.4(ELANE):c.100C>T",
      germline_classification: { description: "Pathogenic", review_status: "criteria provided, single submitter" },
      genes: [{ symbol: "ELANE" }],
    },
  },
};

function stubFetch(body: unknown, status = 200) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("variant parsing", () => {
  it("keeps rsIDs with their alleles and ClinVar significance", () => {
    const v = parseOverlapVariants(overlap);
    expect(v.map((x) => x.id)).toEqual(["rs121912345", "rs999"]);
    expect(v[0]).toMatchObject({ alleles: ["C", "T"], clinical_significance: ["pathogenic"] });
    expect(v[1].clinical_significance).toEqual([]);
    expect(parseOverlapVariants({ error: "x" })).toEqual([]);
  });

  it("reads the germline classification from a ClinVar summary", () => {
    expect(parseClinVarSummary(clinvar, "12345")).toEqual({
      id: "12345", title: "NM_001972.4(ELANE):c.100C>T", significance: "Pathogenic",
      review_status: "criteria provided, single submitter", genes: ["ELANE"],
    });
    expect(parseClinVarSummary(clinvar, "1")).toBeNull();
  });
});

describe("VariantClient", () => {
  it("queries the Ensembl overlap endpoint and caches the answer", async () => {
    const fn = stubFetch(overlap);
    const client = new VariantClient();
    expect((await client.variantsAt("19", 51225100))[0].id).toBe("rs121912345");
    await client.variantsAt("19", 51225100);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(String((fn.mock.calls[0] as unknown[])[0])).toBe("https://rest.ensembl.org/overlap/region/homo_sapiens/19:51225100-51225100?feature=variation");
  });

  it("looks variants up in the target's species", async () => {
    const fn = stubFetch([{ id: "rs27059461", source: "Mouse Genomes Project", start: 100, end: 100, alleles: ["A", "G"] }]);
    const client = new VariantClient();
    expect((await client.variantsAt("7", 100, 100, "mus_musculus"))[0].source).toBe("Mouse Genomes Project");
    await client.getDbSnpAnnotation("rs27059461", "mus_musculus");
    expect(fn.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual([
      "https://rest.ensembl.org/overlap/region/mus_musculus/7:100-100?feature=variation",
      "https://rest.ensembl.org/variation/mus_musculus/rs27059461",
    ]);
  });

  it("normalises ClinVar IDs and skips malformed ones", async () => {
    const fn = stubFetch(clinvar);
    const client = new VariantClient();
    expect((await client.getClinVarAnnotation("VCV000012345.3"))?.significance).toBe("Pathogenic");
    expect(await client.getClinVarAnnotation("not-an-id")).toBeNull();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("reads a dbSNP record", async () => {
    stubFetch({ name: "rs121912345", source: "dbSNP", mappings: [{ start: 5, end: 5, allele_string: "C/T" }], clinical_significance: ["benign"] });
    expect(await new VariantClient().getDbSnpAnnotation("rs121912345")).toMatchObject({ alleles: ["C", "T"], clinical_significance: ["benign"] });
  });

  it("does no network calls offline", async () => {
    const fn = stubFetch(overlap);
    const client = new VariantClient({ forceOffline: true });
    expect(await client.variantsAt("19", 1)).toEqual([]);
    expect(await client.getDbSnpAnnotation("rs1")).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("readIndexToChromosome", () => {
  const t = { strand: -1, genomic_start: 1000, genomic_end: 1134 } as TranscriptStructure;
  it("maps read bases to chromosome positions on either strand", () => {
    expect(readIndexToChromosome(t, { orientation: "same", genomic_offset: 10, read_length: 50 }, 0)).toBe(1124);
    expect(readIndexToChromosome({ ...t, strand: 1 }, { orientation: "same", genomic_offset: 10, read_length: 50 }, 0)).toBe(1010);
    expect(readIndexToChromosome({ strand: 1 } as TranscriptStructure, { orientation: "same", genomic_offset: 0, read_length: 50 }, 0)).toBeNull();
  });
});
