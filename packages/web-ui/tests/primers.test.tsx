import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RescuePrimers } from "../src/features/results/RescuePrimers";
import { koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const primer = (sequence: string, start: number) => ({ sequence, start, length: 20, tm: 60.1, gc_percent: 55 });
const pairs = [
  { forward: primer("CTGGACCCTCCCTCCTGATT", 34), reverse: primer("ATCCTGTCTCCCCTACACCC", 392), product_size: 378, penalty: 0.2, cut_distance_forward: 60, cut_distance_reverse: 278 },
  { forward: primer("CTGGACCCTCCCTCCTGATT", 34), reverse: primer("TCCAGCGAACTTCACCTGAC", 296), product_size: 282, penalty: 0.4, cut_distance_forward: 60, cut_distance_reverse: 182 },
];

describe("RescuePrimers", () => {
  it("designs primers on request and draws the expected gel", async () => {
    const fetchMock = mockFetch({ "/api/analyses/abc/primers": { primer_pairs: pairs } });
    render(<Tooltip.Provider><RescuePrimers recordId="abc" sample={koSample} /></Tooltip.Provider>);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Design primers" }));
    expect(await screen.findByText("ATCCTGTCTCCCCTACACCC")).toBeInTheDocument();
    expect(screen.getByText("378 bp")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Virtual agarose gel" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Pair 2" }));
    expect(screen.getByRole("radio", { name: "Pair 2" })).toBeChecked();
  });

  it("names the genomic region the primers were designed on", async () => {
    const template = { source: "genomic", name: "ELANE · chr19:51,224,700–51,225,699 (+ strand)", length: 1000, note: null };
    mockFetch({ "/api/analyses/abc/primers": { primer_pairs: pairs, template } });
    render(<Tooltip.Provider><RescuePrimers recordId="abc" sample={koSample} /></Tooltip.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Design primers" }));
    expect(await screen.findByText(/Designed on the genomic region, ELANE · chr19:51,224,700–51,225,699 \(\+ strand\) \(1000 bp\); see Sequence › Genomic region\./)).toBeInTheDocument();
  });

  it("says when the primers fell back to the reference read, and why", async () => {
    const template = { source: "read", name: "Reference read · wt.ab1", length: 812, note: "No gene was given, so the genome around the cut is not known" };
    mockFetch({ "/api/analyses/abc/primers": { primer_pairs: pairs, template } });
    render(<Tooltip.Provider><RescuePrimers recordId="abc" sample={koSample} /></Tooltip.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Design primers" }));
    expect(await screen.findByText("Designed on the reference read · wt.ab1 (812 bp). No gene was given, so the genome around the cut is not known.")).toBeInTheDocument();
  });

  it("shows the engine's message when no pair is found", async () => {
    mockFetch({ "/api/analyses/abc/primers": { __status: 422, body: { error: { code: "PRIMERS_NOT_FOUND", message: "Primer3 found no primer pair around the cut" } } } });
    render(<Tooltip.Provider><RescuePrimers recordId="abc" sample={koSample} /></Tooltip.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Design primers" }));
    expect(await screen.findByText("Primer3 found no primer pair around the cut")).toBeInTheDocument();
  });
});
