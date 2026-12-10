import { afterEach, describe, expect, it, vi } from "vitest";
import { exampleUrl, listExamples, loadExample, type ExampleEntry } from "../src/features/new-analysis/examples";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const M5: ExampleEntry = {
  key: "M5_hdr_G214R", title: "HDR knock-in · p.Gly214Arg", summary: "Cas9 with a 100 nt ssODN.", name: "Example: HDR, ELANE p.Gly214Arg",
  mode: "HDR", sample_source: "CLONE", guide: "GTCTGCAACGGGCTAATCCA", donor: "CTGCCTCC", target: "ENST00000263621", species: "homo_sapiens",
  reference: "M5_hdr_G214R/M5_01_WT_control.ab1", samples: ["M5_hdr_G214R/M5_02_homozygous_knockin.ab1", "M5_hdr_G214R/M5_03_heterozygous_knockin.ab1"],
  zip: "M5_hdr_G214R.zip",
};
const M3: ExampleEntry = {
  key: "M3_cbe_exon4_stop", title: "Base editing · CBE stop codon", summary: "BE4max.", name: "Example: CBE",
  mode: "BASE_EDITING", sample_source: "POOL", editor: "CBE", window_start: 4, window_end: 8, guide: "CGTGCAGGTGGCCCAGCTGC",
  target: "ENST00000263621", species: "homo_sapiens", reference: "M3_cbe_exon4_stop/M3_01_WT_control.ab1", samples: ["M3_cbe_exon4_stop/M3_02_edited_100pct.ab1"], zip: "M3_cbe_exon4_stop.zip",
};

describe("examples", () => {
  it("builds URLs under the app's base path", () => {
    expect(exampleUrl("M5_hdr_G214R.zip")).toBe(`${import.meta.env.BASE_URL}examples/M5_hdr_G214R.zip`);
  });

  it("lists the examples from the index", async () => {
    mockFetch({ "/examples/examples.json": [M5, M3] });
    expect((await listExamples()).map((e) => e.key)).toEqual(["M5_hdr_G214R", "M3_cbe_exon4_stop"]);
  });

  it("turns an example into a form preset with File objects named after the trace", async () => {
    mockFetch({ "/examples/examples.json": [M5, M3], "/examples/M5_hdr_G214R/": "ABIF" });
    const { entry, preset, missing } = await loadExample("M5_hdr_G214R");
    expect(entry.title).toBe("HDR knock-in · p.Gly214Arg");
    expect(missing).toEqual([]);
    expect(preset.mode).toBe("HDR");
    expect(preset.reference?.name).toBe("M5_01_WT_control.ab1");
    expect(preset.reverseReference).toBeNull();
    expect(preset.samples.map((f) => f.name)).toEqual(["M5_02_homozygous_knockin.ab1", "M5_03_heterozygous_knockin.ab1"]);
    expect(preset.source).toBe("CLONE");
    expect(preset.donor).toBe("CTGCCTCC");
    expect(preset.baseEditor).toBeNull();
    expect(preset.target).toBe("ENST00000263621");
    expect(preset.name).toBe("Example: HDR, ELANE p.Gly214Arg");
  });

  it("carries the editor and window of a base-editing example", async () => {
    mockFetch({ "/examples/examples.json": [M5, M3], "/examples/M3_cbe_exon4_stop/": "ABIF" });
    const { preset } = await loadExample("M3_cbe_exon4_stop");
    expect(preset.baseEditor).toEqual({ type: "CBE", window_start: 4, window_end: 8 });
    expect(preset.source).toBe("POOL");
  });

  it("fills what it can and names the files it could not fetch", async () => {
    mockFetch({
      "/examples/examples.json": [M5],
      "/examples/M5_hdr_G214R/M5_03": { __status: 404, body: {} },
      "/examples/M5_hdr_G214R/": "ABIF",
    });
    const { preset, missing } = await loadExample("M5_hdr_G214R");
    expect(missing).toEqual(["M5_03_heterozygous_knockin.ab1"]);
    expect(preset.samples.map((f) => f.name)).toEqual(["M5_02_homozygous_knockin.ab1"]);
    expect(preset.reference?.name).toBe("M5_01_WT_control.ab1");
  });

  it("says so when the key is unknown", async () => {
    mockFetch({ "/examples/examples.json": [M5] });
    await expect(loadExample("M9_nothing")).rejects.toThrow("There is no example called M9_nothing");
  });

  it("says so in one plain sentence whenever the index cannot be used", async () => {
    const MESSAGE = "The examples could not be loaded.";
    mockFetch({ "/examples/examples.json": { __status: 404, body: {} } });
    await expect(listExamples()).rejects.toThrow(MESSAGE);
    // Offline
    mockFetch({ "/examples/examples.json": () => { throw new TypeError("Failed to fetch"); } });
    await expect(listExamples()).rejects.toThrow(MESSAGE);
    // A static host answering a wrong path with the app's own index.html
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!doctype html><html></html>", { status: 200, headers: { "Content-Type": "text/html" } })));
    await expect(listExamples()).rejects.toThrow(MESSAGE);
    // JSON that is not a list
    mockFetch({ "/examples/examples.json": { examples: [] } });
    await expect(listExamples()).rejects.toThrow(MESSAGE);
  });

  it("counts a trace answered with an HTML page as missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("examples.json")) return new Response(JSON.stringify([M5]), { headers: { "Content-Type": "application/json" } });
        if (url.includes("M5_03")) return new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } });
        return new Response("ABIF", { headers: { "Content-Type": "application/octet-stream" } });
      })
    );
    const { missing, preset } = await loadExample("M5_hdr_G214R");
    expect(missing).toEqual(["M5_03_heterozygous_knockin.ab1"]);
    expect(preset.samples).toHaveLength(1);
  });
});
