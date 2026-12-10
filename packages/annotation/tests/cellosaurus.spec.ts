import { afterEach, describe, expect, it, vi } from "vitest";
import { CellosaurusClient, parseCellosaurusEntry } from "../src/cellosaurus.js";

afterEach(() => vi.unstubAllGlobals());

const entry = (ac: string, names: string[], extra: Record<string, unknown> = {}) => ({
  "accession-list": [{ type: "primary", value: ac }],
  "name-list": names.map((value, i) => ({ type: i === 0 ? "identifier" : "synonym", value })),
  ...extra,
});
const HAP1 = entry("CVCL_Y019", ["HAP1", "HAP-1"], {
  category: "Cancer cell line",
  sex: "Male",
  "species-list": [{ label: "Homo sapiens (Human)" }],
  "disease-list": [{ label: "Chronic myeloid leukemia" }],
  "xref-list": [{ database: "DepMap", accession: "ACH-002475" }],
});
const wrap = (...list: unknown[]) => ({ Cellosaurus: { "cell-line-list": list } });

function route(fn: (url: string) => unknown) {
  const mock = vi.fn(async (url: RequestInfo | URL) => {
    const body = fn(decodeURIComponent(String(url)));
    return body === undefined ? new Response("", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("Cellosaurus", () => {
  it("parses identity, problems and the DepMap link", () => {
    const chang = entry("CVCL_0238", ["Chang Liver"], { "comment-list": [{ category: "Problematic cell line", value: "Contaminated. Shown to be a HeLa derivative" }] });
    expect(parseCellosaurusEntry(HAP1)).toEqual({
      accession: "CVCL_Y019", name: "HAP1", species: "Homo sapiens (Human)", sex: "Male",
      disease: "Chronic myeloid leukemia", category: "Cancer cell line", problematic: null, depmap_id: "ACH-002475",
    });
    expect(parseCellosaurusEntry(chang).problematic).toMatch(/HeLa derivative/);
  });

  it("prefers the exact line over derived lines and matches loosely typed names", async () => {
    const fetchMock = route((url) => {
      if (url.includes("/search/cell-line")) return wrap(entry("CVCL_A1", ["HAP1 AAK1 (-)"]), entry("CVCL_Y019", ["HAP1", "HAP-1"]));
      if (url.includes("/cell-line/CVCL_Y019")) return wrap(HAP1);
      return undefined;
    });
    const client = new CellosaurusClient();
    expect((await client.lookup("hap-1"))?.accession).toBe("CVCL_Y019");
    const calls = fetchMock.mock.calls.length;
    await client.lookup("HAP-1"); // cached under the same normalised name
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("returns null for unknown names and stays offline when asked", async () => {
    route(() => wrap());
    expect(await new CellosaurusClient().lookup("not-a-line")).toBeNull();
    const fetchMock = route(() => wrap(HAP1));
    expect(await new CellosaurusClient({ forceOffline: true }).lookup("HAP1")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Cellosaurus query validation", () => {
  it("does not query the API for names with Lucene operators or odd characters", async () => {
    const mock = route(() => undefined);
    const client = new CellosaurusClient();
    for (const bad of ["K562*", "id:CVCL_* OR x", "a^2", "line~1", "x:y", "a\\b", "x".repeat(65)]) {
      expect(await client.lookup(bad)).toBeNull();
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it("still allows ordinary cell-line names", async () => {
    const mock = route(() => undefined);
    const client = new CellosaurusClient();
    await client.lookup("HEK 293T");
    await client.lookup("K-562");
    expect(mock).toHaveBeenCalled();
  });
});
