import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cellLineRecord } from "../src/cellline.js";
import { DepMapData, EFFECT_MISSING, summariseProfile, type CnSegment } from "../src/depmap.js";
import { geneSymbol, parseCsv } from "../src/depmap-sync.js";

/** A two-line, two-gene DepMap release in the layout depmap-sync writes. */
async function fixture(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "depmap-"));
  const put = (name: string, data: unknown) => writeFile(path.join(dir, name), JSON.stringify(data));
  const cn: Record<string, CnSegment[]> = {
    "ACH-1": [["19", 1, 60_000_000, 3, 1, false]],
    "ACH-2": [["19", 1, 60_000_000, 3, 0, true]],
  };
  await put("models.json", [{ model_id: "ACH-1", name: "LINE1", rrid: "CVCL_0001" }, { model_id: "ACH-2", name: "HAPLOID", rrid: "CVCL_0002" }]);
  await put("copy_number.json", cn);
  await put("copy_number_summary.json", { "ACH-1": summariseProfile(cn["ACH-1"]), "ACH-2": { genome_loh_fraction: 0.83, modal_copies: 3 } });
  await put("common_essentials.json", ["RPL3"]);
  await put("effect_genes.json", ["ELANE", "RPL3"]);
  await put("effect_models.json", ["ACH-1", "ACH-2"]);
  // gene-major: ELANE in ACH-1, ACH-2; then RPL3
  await writeFile(path.join(dir, "gene_effect.bin"), Buffer.from(new Int16Array([-40, EFFECT_MISSING, -1500, -1400]).buffer));
  await put("manifest.json", { release: "test" });
  return dir;
}

const cellosaurus = (accession: string | null, name = "LINE1") =>
  ({ lookup: async () => (accession ? { accession, name, problematic: null, depmap_id: null, species: null, sex: null, disease: null, category: null } : null) }) as never;

describe("DepMap data", () => {
  it("reads copy number, gene effect and essential genes", async () => {
    const d = new DepMapData(await fixture());
    expect(d.available).toBe(true);
    expect(await d.modelForCellosaurus("cvcl_0001")).toMatchObject({ model_id: "ACH-1" });
    expect(await d.copyNumberAt("ACH-1", "chr19", 51_230_447)).toEqual({ copies: 3, minor_allele_copies: 1, loh: false, genome_loh_fraction: 0 });
    expect(await d.copyNumberAt("ACH-1", "1", 5)).toBeNull();
    expect(await d.geneEffect("elane", "ACH-1")).toBe(-0.04);
    expect(await d.geneEffect("ELANE", "ACH-2")).toBeNull();
    expect(await d.isCommonEssential("RPL3")).toBe(true);
    expect(new DepMapData("/nonexistent").available).toBe(false);
  });

  it("parses DepMap CSVs", () => {
    expect(parseCsv('a,b\n1,"x, ""y""\nz"\n')).toEqual([["a", "b"], ["1", 'x, "y"\nz']]);
    expect(geneSymbol("A1BG (1)")).toBe("A1BG");
  });
});

describe("genome ploidy", () => {
  const deps = async (accession: string, name: string) => ({ cellosaurus: cellosaurus(accession, name), depmap: new DepMapData(await fixture()), config: { offline: false } });

  it("names the ploidy from the line's DepMap profile, even without a target", async () => {
    const r = await cellLineRecord("line1", null, null, null, await deps("CVCL_0001", "LINE1"));
    expect(r.ploidy).toEqual({ label: "near-triploid", copies: 3, source: "DepMap" });
  });

  it("takes known karyotypes over a DepMap fit that is unreliable", async () => {
    // HAP1's DepMap profile reads as whole-genome triploid LOH; it is near-haploid
    expect((await cellLineRecord("hap1", null, null, null, await deps("CVCL_Y019", "HAP1"))).ploidy).toEqual({ label: "near-haploid", copies: 1, source: "literature" });
    expect((await cellLineRecord("haploid", null, null, null, await deps("CVCL_0002", "HAPLOID"))).ploidy).toBeNull();
    expect((await cellLineRecord("293t", null, null, null, await deps("CVCL_0063", "HEK293T"))).ploidy).toMatchObject({ label: "hypotriploid", source: "literature" });
  });

  it("has no ploidy for a line Cellosaurus does not know", async () => {
    const r = await cellLineRecord("nope", null, null, null, { cellosaurus: cellosaurus(null), depmap: new DepMapData(await fixture()), config: { offline: false } });
    expect(r.ploidy).toBeNull();
  });
});

describe("cell line record", () => {
  const locus = { chromosome: "19", position: 51_230_447 };

  it("uses DepMap copies for genotypes when the profile is sound", async () => {
    const r = await cellLineRecord("line1", "ELANE", locus, null, { cellosaurus: cellosaurus("CVCL_0001"), depmap: new DepMapData(await fixture()), config: { offline: false } });
    expect(r).toMatchObject({ depmap_id: "ACH-1", locus_copies: 3, copies_source: "DepMap", genotype_copies: 3, gene_effect: -0.04 });
    expect(r.issues.map((i) => i.code)).toEqual(["LOCUS_COPIES", "NOT_A_DEPENDENCY"]);
  });

  it("falls back to 2 copies on a whole-genome LOH profile unless the user sets them", async () => {
    const deps = { cellosaurus: cellosaurus("CVCL_0002", "HAPLOID"), depmap: new DepMapData(await fixture()), config: { offline: false } };
    const auto = await cellLineRecord("haploid", "ELANE", locus, null, deps);
    expect(auto.genotype_copies).toBeNull();
    expect(auto.issues.map((i) => i.code)).toContain("UNRELIABLE_COPY_NUMBER");
    expect((await cellLineRecord("haploid", "ELANE", locus, 1, deps)).genotype_copies).toBe(1);
  });

  it("reports an unknown line and missing DepMap data", async () => {
    const r = await cellLineRecord("nope", "ELANE", locus, null, { cellosaurus: cellosaurus(null), depmap: new DepMapData("/nonexistent"), config: { offline: false } });
    expect(r.issues.map((i) => i.code)).toEqual(["UNKNOWN_CELL_LINE"]);
    expect(r.depmap).toBe("not_installed");
    const down = { lookup: async () => { throw new Error("timeout"); } } as never;
    const failed = await cellLineRecord("HAP1", "ELANE", locus, null, { cellosaurus: down, depmap: new DepMapData("/nonexistent"), config: { offline: false } });
    expect(failed.issues.map((i) => i.code)).toEqual(["CELL_LINE_UNCHECKED"]);
  });

  it("leaves DepMap out for a non-human target but still names the line", async () => {
    const deps = { cellosaurus: cellosaurus("CVCL_0001"), depmap: new DepMapData(await fixture()), config: { offline: false } };
    const r = await cellLineRecord("line1", "Elane", locus, null, deps, "mus_musculus");
    expect(r).toMatchObject({ name: "LINE1", accession: "CVCL_0001", depmap: "not_applicable", gene_effect: null, common_essential: null, locus_copies: null, genotype_copies: null });
    expect(r.issues.map((i) => i.code)).toEqual(["DEPMAP_HUMAN_ONLY"]);
    expect((await cellLineRecord("line1", "Elane", locus, 3, deps, "mus_musculus")).genotype_copies).toBe(3);
  });
});
