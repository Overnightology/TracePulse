import { afterEach, describe, expect, it, vi } from "vitest";
import { meanPlddt, plddtBand, plddtFromPdb, scalePdbConfidence, StructureClient } from "../src/alphafold.js";

afterEach(() => vi.unstubAllGlobals());

const atom = (serial: number, name: string, res: number, b: number) =>
  `ATOM  ${String(serial).padStart(5)} ${name.padEnd(4)} MET A${String(res).padStart(4)}      -7.067 -10.000 -19.107  1.00${b.toFixed(2).padStart(6)}           C  `;

const ESM_PDB = [atom(1, "N", 1, 0.8), atom(2, "CA", 1, 0.87), atom(10, "CA", 2, 0.9), "END"].join("\n");

const listing = [{ entryId: "AF-P08246-F1", cifUrl: "https://af/AF-P08246-F1-model_v6.cif", plddtDocUrl: "https://af/conf.json", globalMetricValue: 77.44 }];
const confidence = { residueNumber: [1, 2, 3], confidenceScore: [95.1, 60, 30.5] };

function routeFetch(routes: Record<string, unknown>) {
  const fn = vi.fn(async (url: RequestInfo | URL) => {
    const hit = Object.entries(routes).find(([k]) => String(url).startsWith(k));
    if (!hit) return new Response("not found", { status: 404 });
    return new Response(typeof hit[1] === "string" ? hit[1] : JSON.stringify(hit[1]), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("pLDDT helpers", () => {
  it("reads CA B-factors and scales ESMFold's 0-1 confidence", () => {
    expect(plddtFromPdb(ESM_PDB)).toEqual([87, 90]);
    expect(plddtFromPdb([atom(2, "CA", 1, 92.5)].join("\n"))).toEqual([92.5]);
  });
  it("rewrites ESMFold B-factors on AlphaFold's 0-100 scale", () => {
    const scaled = scalePdbConfidence(ESM_PDB);
    expect(scaled.split("\n")[1]).toBe(atom(2, "CA", 1, 87));
    expect(plddtFromPdb(scaled)).toEqual([87, 90]);
    expect(scalePdbConfidence(scaled)).toBe(scaled);
  });
  it("averages and bands scores like AlphaFold", () => {
    expect(meanPlddt([90, 70])).toBe(80);
    expect([95, 80, 60, 20].map(plddtBand)).toEqual(["VERY_HIGH", "CONFIDENT", "LOW", "VERY_LOW"]);
  });
});

describe("StructureClient", () => {
  it("returns the latest AlphaFold model with per-residue pLDDT", async () => {
    const fn = routeFetch({ "https://alphafold.ebi.ac.uk/api/prediction/P08246": listing, "https://af/conf.json": confidence });
    const client = new StructureClient();
    const s = await client.getAlphaFoldStructure("P08246");
    expect(s).toMatchObject({ source: "AlphaFold", model_url: "https://af/AF-P08246-F1-model_v6.cif", plddt: [95.1, 60, 30.5], mean_plddt: 77.44 });
    await client.getAlphaFoldStructure("P08246");
    expect(fn).toHaveBeenCalledTimes(2); // listing + confidence, then cached
  });

  it("returns null when AlphaFold DB has no model", async () => {
    routeFetch({});
    expect(await new StructureClient().getAlphaFoldStructure("Q00000")).toBeNull();
  });

  it("folds a sequence with ESMFold", async () => {
    const fn = routeFetch({ "https://api.esmatlas.com": ESM_PDB });
    const s = await new StructureClient().getEsmFoldStructure("MK*");
    expect(s).toMatchObject({ source: "ESMFold", plddt: [87, 90], mean_plddt: 88.5 });
    expect((fn.mock.calls[0] as unknown[])[1]).toMatchObject({ method: "POST", body: "MK" });
  });

  it("rejects sequences ESMFold cannot fold and stays offline when asked", async () => {
    const fn = routeFetch({});
    const client = new StructureClient();
    await expect(client.getEsmFoldStructure("MKX")).rejects.toThrow("standard amino acids");
    await expect(client.getEsmFoldStructure("M".repeat(401))).rejects.toThrow("400");
    const offline = new StructureClient({ forceOffline: true });
    expect(await offline.getAlphaFoldStructure("P08246")).toBeNull();
    expect(await offline.getEsmFoldStructure("MK")).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });
});
