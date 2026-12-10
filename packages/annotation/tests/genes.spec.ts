import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneSuggestClient, rankSuggestions } from "../src/genes.js";

const hit = (symbol: string, name: string, type = "protein-coding") => ({ symbol, name, type_of_gene: type, ensembl: { gene: `ENSG_${symbol}` } });

describe("gene suggestions", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("puts the exact symbol first, then coding genes, then the shortest name", () => {
    const hits = [hit("TP53TG1", "TP53 target 1", "ncRNA"), hit("TP53I11", "p53 inducible 11"), hit("TP53", "tumor protein p53"), hit("TP53RK", "TP53 regulating kinase")];
    expect(rankSuggestions("tp53", hits, 3).map((s) => s.symbol)).toEqual(["TP53", "TP53RK", "TP53I11"]);
  });

  it("drops genes Ensembl does not know and repeats of a symbol", () => {
    const hits = [hit("ela2", "elastase 2"), { symbol: "ela2", name: "elastase 2" }, { ...hit("ela2", "elastase 2"), ensembl: [{ gene: "ENSDARG1" }] }, { symbol: "ela9", name: "no ensembl" }];
    expect(rankSuggestions("ela", hits, 8)).toEqual([{ symbol: "ela2", name: "elastase 2", ensembl_gene: "ENSG_ela2" }]);
  });

  it("asks MyGene for the chosen species by its taxon, and remembers the answer", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ hits: [hit("ela2", "elastase 2"), hit("ela2l", "elastase 2 like")] })));
    vi.stubGlobal("fetch", fetch);
    const client = new GeneSuggestClient();
    expect((await client.suggest("ela2", "danio_rerio")).map((s) => s.symbol)).toEqual(["ela2", "ela2l"]);
    await client.suggest("ELA2", "danio_rerio");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain("species=7955");
  });

  it("asks nothing offline, for one letter, or for text that is not a gene name", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await new GeneSuggestClient({ forceOffline: true }).suggest("ELANE", "homo_sapiens")).toEqual([]);
    expect(await new GeneSuggestClient().suggest("C", "homo_sapiens")).toEqual([]);
    expect(await new GeneSuggestClient().suggest("ELANE OR *", "homo_sapiens")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
