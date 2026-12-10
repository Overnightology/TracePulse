import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRegulatoryFeatures, PROMOTER_WINDOW_BP, regionAtOffset, RegulationClient } from "../src/regulation.js";
import type { TranscriptStructure } from "../src/types.js";

afterEach(() => vi.unstubAllGlobals());

// exon 1 at offsets 0..29, intron 30..69, exon 2 at 70..129
const tx = {
  transcript_id: "ENSTTEST",
  strand: 1,
  exons: [
    { exon_number: 1, exon_id: "E1", cdna_start: 1, cdna_end: 30, length: 30, genomic_offset_start: 0, genomic_offset_end: 30 },
    { exon_number: 2, exon_id: "E2", cdna_start: 31, cdna_end: 90, length: 60, genomic_offset_start: 70, genomic_offset_end: 130 },
  ],
  genomic_sequence: "N".repeat(130),
} as unknown as TranscriptStructure;

// Ensembl's answer for chr19:850000-852300, around ELANE
const overlap = [
  { id: "ENSR19_9C56", start: 850524, end: 851024, description: "promoter", feature_type: "regulatory", source: "Ensembl" },
  { id: "ENSR19_57FZC", start: 857155, end: 857176, description: "CTCF_binding_site", feature_type: "regulatory" },
  { id: "rs1", start: 1, end: 1, feature_type: "variation" },
];

describe("cut region", () => {
  it("tells exons from introns inside the transcript", () => {
    expect(regionAtOffset(tx, 10)).toEqual({ kind: "EXONIC", distance: null });
    expect(regionAtOffset(tx, 45)).toEqual({ kind: "INTRONIC", distance: null });
  });

  it("calls a cut upstream of the start site promoter, not intronic", () => {
    expect(regionAtOffset(tx, -60)).toEqual({ kind: "PROMOTER", distance: 60 });
    expect(regionAtOffset(tx, -PROMOTER_WINDOW_BP)).toEqual({ kind: "PROMOTER", distance: PROMOTER_WINDOW_BP });
    expect(regionAtOffset(tx, -PROMOTER_WINDOW_BP - 1)).toEqual({ kind: "UPSTREAM", distance: PROMOTER_WINDOW_BP + 1 });
  });

  it("calls a cut past the last base downstream", () => {
    expect(regionAtOffset(tx, 129)).toEqual({ kind: "EXONIC", distance: null });
    expect(regionAtOffset(tx, 130)).toEqual({ kind: "DOWNSTREAM", distance: 1 });
  });
});

describe("regulatory features", () => {
  it("keeps Regulatory Build features with their type", () => {
    expect(parseRegulatoryFeatures(overlap)).toEqual([
      { id: "ENSR19_9C56", type: "promoter", start: 850524, end: 851024 },
      { id: "ENSR19_57FZC", type: "CTCF_binding_site", start: 857155, end: 857176 },
    ]);
    expect(parseRegulatoryFeatures({ error: "x" })).toEqual([]);
  });

  it("asks the overlap endpoint once per position", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(overlap.slice(0, 1)), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new RegulationClient({ ensemblUrl: "https://ens.test" });
    const features = await client.featuresAt("19", 850600);
    expect(features?.map((f) => f.id)).toEqual(["ENSR19_9C56"]);
    await client.featuresAt("19", 850600);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://ens.test/overlap/region/homo_sapiens/19:850600-850600?feature=regulatory");
  });

  it("reports an empty position as no features", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
    expect(await new RegulationClient().featuresAt("19", 852243)).toEqual([]);
  });

  it("makes no lookup for a species without a Regulatory Build, or offline", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await new RegulationClient().featuresAt("1", 100, "danio_rerio")).toBeNull();
    expect(await new RegulationClient({ forceOffline: true }).featuresAt("19", 100)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when Ensembl fails, so the caller can say so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    await expect(new RegulationClient().featuresAt("19", 100)).rejects.toThrow(/HTTP 503/);
  });
});
