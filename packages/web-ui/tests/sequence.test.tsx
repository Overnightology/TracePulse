import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SequenceTrack } from "../src/api/types";
import { assignLanes, basesPerRow, complement, cutsInRow, translateRow, wrapRows } from "../src/features/sequence/layout";
import { SequenceTab } from "../src/features/sequence/SequenceTab";
import { SequenceView } from "../src/features/sequence/SequenceView";
import { LinearMap } from "../src/features/sequence/LinearMap";
import { koRecord, koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const track: SequenceTrack = {
  kind: "dna",
  name: "Test",
  sequence: "GGGATGGCCTAAGGG",
  features: [
    { id: "cds", kind: "cds", start: 3, end: 12, strand: 1, label: "CDS" },
    { id: "guide", kind: "guide", start: 5, end: 14, strand: -1, label: "sgRNA" },
    { id: "cut", kind: "cut", start: 8, end: 8, strand: 0, label: "Cut" },
  ],
  translation: { start: 3, end: 12 },
};

describe("layout", () => {
  it("wraps rows and sizes them to the width", () => {
    expect(wrapRows(25, 10)).toEqual([{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 25 }]);
    expect(basesPerRow(1000)).toBe(110);
    expect(basesPerRow(200)).toBe(30);
  });
  it("stacks overlapping features into lanes and clips them to the row", () => {
    const lanes = assignLanes(track.features, { start: 0, end: 10 });
    expect(lanes.map((f) => [f.id, f.lane, f.clippedStart, f.clippedEnd])).toEqual([["cds", 0, 3, 10], ["guide", 1, 5, 10]]);
    expect(cutsInRow(track.features, { start: 0, end: 10 })).toEqual([8]);
  });
  it("translates codons centred in the row", () => {
    expect(translateRow(track.sequence, track.translation, { start: 0, end: 15 }).map((a) => a.aa).join("")).toBe("MA*");
    expect(complement("ACGTN")).toBe("TGCAN");
  });
});

describe("SequenceView", () => {
  it("renders strands, translation and features", () => {
    const { container } = render(<SequenceView track={track} />);
    expect(screen.getByText("GGGATGGCCTAAGGG")).toBeInTheDocument();
    expect(screen.getByText("CCCTACCGGATTCCC")).toBeInTheDocument();
    expect(container.querySelector(".tp-feat--guide.is-rev")).not.toBeNull();
    expect(container.querySelectorAll(".tp-seq-aa-cell")).toHaveLength(3);
  });
});

describe("LinearMap", () => {
  it("labels the scale in bases for DNA and amino acids for protein", () => {
    const { unmount } = render(<LinearMap track={track} onJump={() => undefined} />);
    expect(screen.getByText("Base position")).toBeInTheDocument();
    unmount();
    render(<LinearMap track={{ ...track, kind: "protein", sequence: "MPLLLLLPLLWAGALA" }} onJump={() => undefined} />);
    expect(screen.getByText("Amino acid position")).toBeInTheDocument();
    expect(screen.queryByText("Base position")).not.toBeInTheDocument();
  });
});

describe("SequenceTab", () => {
  it("loads the sequence context and lists sources", async () => {
    mockFetch({
      "/api/analyses/mug12rka-9c156a/structures": { uniprot: "P08246", structures: ["5IHB"] },
      "/api/analyses/mug12rka-9c156a/sequence": { amplicon: track, transcript: { ...track, name: "ELANE · ENST" }, protein: null, notes: [] },
    });
    render(<Tooltip.Provider><SequenceTab record={koRecord} sample={koSample} /></Tooltip.Provider>);
    expect(await screen.findByRole("radio", { name: "Transcript" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Protein" })).not.toBeInTheDocument();
    expect(screen.getByText("Test")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Genomic region" })).not.toBeInTheDocument();
  });

  it("shows the genomic region and says the rescue primers are designed on it", async () => {
    mockFetch({
      "/api/analyses/mug12rka-9c156a/structures": { uniprot: "P08246", structures: [] },
      "/api/analyses/mug12rka-9c156a/sequence": { amplicon: track, genomic: { ...track, name: "ELANE · chr19:1–1,000 (+ strand)" }, transcript: null, protein: null, notes: [] },
    });
    render(<Tooltip.Provider><SequenceTab record={koRecord} sample={koSample} /></Tooltip.Provider>);
    fireEvent.click(await screen.findByRole("radio", { name: "Genomic region" }));
    expect(screen.getByText("ELANE · chr19:1–1,000 (+ strand)")).toBeInTheDocument();
    expect(screen.getByText("Rescue primers (Quality tab) are designed on this sequence.")).toBeInTheDocument();
  });
});
