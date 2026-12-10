import { describe, expect, it } from "vitest";
import type { TranscriptStructure } from "@tracepulse/annotation";
import { resolveTarget, transcriptCoverage } from "../src/biology.js";

const mouse = { transcript_id: "ENSMUST00000000001", gene_symbol: "Elane", species: "mus_musculus" } as TranscriptStructure;

/** An Ensembl client that records the species it was asked for. */
function ensembl() {
  const asked: string[] = [];
  const client = {
    getTranscriptStructure: async (_q: string, species?: string) => {
      asked.push(species ?? "(none)");
      return mouse;
    },
    getGeneTranscripts: async (_q: string, species?: string) => {
      asked.push(species ?? "(none)");
      throw new Error("stop here");
    },
    getUniprotAccession: async () => "Q63994",
  };
  return { asked, deps: { ensembl: client } as never };
}

describe("target species", () => {
  it("looks the target up in the species chosen, and records the species Ensembl reports", async () => {
    const { asked, deps } = ensembl();
    const { target } = await resolveTarget("Elane", undefined, deps, "mus_musculus");
    expect(asked).toEqual(["mus_musculus"]);
    expect(target).toMatchObject({ species: "mus_musculus", transcript_id: "ENSMUST00000000001", gene_symbol: "Elane", uniprot_accession: "Q63994" });
  });

  it("defaults to human and keeps the species on an unresolved target", async () => {
    const { asked, deps } = ensembl();
    await resolveTarget("ELANE", undefined, deps);
    expect(asked).toEqual(["homo_sapiens"]);
    const failing = { ensembl: { getTranscriptStructure: async () => { throw new Error("not found"); } } } as never;
    expect((await resolveTarget("elane", undefined, failing, "danio_rerio")).target).toMatchObject({ status: "UNRESOLVED", species: "danio_rerio" });
  });

  it("shows the reason Ensembl failed rather than the generic wrapper", async () => {
    const wrapped = new Error("Transcript structure for 'elane' could not be retrieved", { cause: new Error("Ensembl has no zebrafish gene named 'elane'") });
    const failing = { ensembl: { getTranscriptStructure: async () => { throw wrapped; } } } as never;
    const { target } = await resolveTarget("elane", undefined, failing, "danio_rerio");
    expect(target?.message).toBe("Could not load elane from Ensembl: Ensembl has no zebrafish gene named 'elane'");
  });

  it("checks transcript coverage in the chosen species", async () => {
    const { asked, deps } = ensembl();
    await expect(transcriptCoverage("Elane", "GGGACCAGTGGCTGAACAGG", deps, "mus_musculus")).rejects.toThrow("stop here");
    expect(asked).toEqual(["mus_musculus"]);
  });
});
