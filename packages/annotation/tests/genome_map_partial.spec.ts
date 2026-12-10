/**
 * A real read covers a few hundred bases somewhere in the gene, usually nowhere near the
 * transcript's 5' end. Mapping has to work for such a read, because the codon
 * consequences and the known-variant lookup are both built on it.
 */

import { describe, expect, it } from "vitest";
import { mapReadToTranscript, readIndexToGenomic, reverseComplement } from "../src/genome_map.js";
import type { TranscriptStructure } from "../src/types.js";

// 600 bases of unique-enough sequence standing in for a gene span
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const random = rng(7);
const GENOMIC = Array.from({ length: 600 }, () => "ACGT"[Math.floor(random() * 4)]).join("");

const tx = { genomic_sequence: GENOMIC, chromosome: "19", strand: 1 } as unknown as TranscriptStructure;

describe("mapping a read that does not reach the transcript start", () => {
  it("maps a read taken from the middle of the span", () => {
    const read = GENOMIC.slice(400, 560);
    const m = mapReadToTranscript(read, tx)!;
    expect(m).not.toBeNull();
    expect(m.orientation).toBe("same");
    expect(readIndexToGenomic(m, 0)).toBe(400);
    expect(readIndexToGenomic(m, 20)).toBe(420);
  });

  it("maps a read that runs off the end of the span", () => {
    const read = GENOMIC.slice(520) + "TTAGGCATCAGGCATTACGA";
    const m = mapReadToTranscript(read, tx)!;
    expect(readIndexToGenomic(m, 0)).toBe(520);
  });

  it("maps a read with flanking primer sequence at the start", () => {
    const read = "TTTTGCAGTCAGGATCCATG" + GENOMIC.slice(300, 500);
    const m = mapReadToTranscript(read, tx)!;
    expect(readIndexToGenomic(m, 20)).toBe(300);
  });

  it("maps a reverse read from the middle of the span", () => {
    const read = reverseComplement(GENOMIC.slice(400, 560));
    const m = mapReadToTranscript(read, tx)!;
    expect(m.orientation).toBe("reverse");
    // The last base of a reverse read is the first base of the forward region
    expect(readIndexToGenomic(m, read.length - 1)).toBe(400);
    expect(readIndexToGenomic(m, 0)).toBe(559);
  });

  it("maps a read whose first bases are miscalled", () => {
    const read = "NNNNNNNNNN" + GENOMIC.slice(210, 420);
    const m = mapReadToTranscript(read, tx)!;
    expect(readIndexToGenomic(m, 10)).toBe(210);
  });

  it("still maps a read that does reach the transcript start", () => {
    const read = "ACGTACGTACGTACGTACGTAC" + GENOMIC.slice(0, 300);
    const m = mapReadToTranscript(read, tx)!;
    expect(readIndexToGenomic(m, 22)).toBe(0);
  });

  it("returns null for a read from somewhere else", () => {
    expect(mapReadToTranscript("TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT", tx)).toBeNull();
  });

  it("returns null when there is no genomic sequence to map against", () => {
    expect(mapReadToTranscript(GENOMIC.slice(0, 100), {} as TranscriptStructure)).toBeNull();
  });
});
