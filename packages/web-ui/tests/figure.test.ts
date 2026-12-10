import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { ViewerTrace } from "../src/api/types";
import { drawChromatogram, type Ctx2D } from "../src/features/results/chromatogram/draw";
import { forwardViews } from "../src/features/results/chromatogram/views";
import { AlleleTable } from "../src/features/results/outcome/AlleleTable";
import { NucleotideQuilt } from "../src/features/results/outcome/NucleotideQuilt";
import { SizesFigure } from "../src/features/results/outcome/OutcomeTab";
import { chromatogramSvg, componentSvg, htmlComponentSvg } from "../src/lib/figure";
import { SvgCanvas } from "../src/lib/svgCanvas";
import { beRecord, hdrSample, koRecord, koSample, peRecord } from "./fixtures";

function syntheticTrace(bases: string): ViewerTrace {
  const n = bases.length;
  const peaks = Array.from({ length: n }, (_, i) => 6 + i * 12);
  const channels = { A: [] as number[], C: [] as number[], G: [] as number[], T: [] as number[] };
  for (let p = 0; p < n * 12 + 12; p++) {
    const i = Math.round((p - 6) / 12);
    for (const b of ["A", "C", "G", "T"] as const) channels[b].push(bases[i] === b ? 1000 * Math.exp(-(((p - 6 - i * 12) / 3) ** 2)) : 20);
  }
  return { sample_id: "t", length: n * 12 + 12, channels, base_calls: bases, phred_scores: Array(n).fill(40), peak_locations: peaks };
}

const trace = syntheticTrace("ACGT".repeat(80));
const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml");

/** Counts what drawChromatogram asks a canvas to draw. */
function countingCanvas() {
  const counts = { stroke: 0, fillText: 0, fillRect: 0 };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, prop: string) => {
      if (prop in counts) return () => counts[prop as keyof typeof counts]++;
      if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
      if (prop in target) return target[prop];
      return () => undefined;
    },
    set: (target, prop: string, value) => ((target[prop] = value), true),
  });
  return { ctx: ctx as unknown as Ctx2D, counts };
}

describe("chromatogram SVG", () => {
  it("is the app's own drawing: every stroke, label and shading of the canvas, as SVG", () => {
    const [, edited] = forwardViews(koRecord, koSample, trace, trace);
    const canvas = countingCanvas();
    drawChromatogram(canvas.ctx, edited.view, 960);
    const svg = new SvgCanvas();
    drawChromatogram(svg, edited.view, 960);
    const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg">${svg.markup()}</svg>`);
    expect(doc.getElementsByTagName("path")).toHaveLength(canvas.counts.stroke);
    expect(doc.getElementsByTagName("text")).toHaveLength(canvas.counts.fillText);
    expect(doc.getElementsByTagName("rect")).toHaveLength(canvas.counts.fillRect);
    expect(canvas.counts.stroke).toBeGreaterThan(4);
  });

  it("stacks the tracks under their labels, well-formed even for names with markup characters", () => {
    const sample = { ...koSample, file_name: 'clone<3>&"x".ab1' };
    const doc = parse(chromatogramSvg(forwardViews(koRecord, sample, trace, trace)));
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(doc.documentElement.textContent).toContain('clone<3>&"x".ab1');
    expect(doc.documentElement.textContent).toContain("Reference");
    expect(doc.documentElement.innerHTML).not.toContain("rgba(");
  });
});

describe("outcome figure SVG", () => {
  it("is the Outcome tab's indel plot, without the app's classes", () => {
    const svg = componentSvg(createElement(SizesFigure, { record: koRecord, sample: koSample }));
    const doc = parse(svg);
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    // the outer figure, and the histogram inside it
    expect(doc.getElementsByTagName("svg")).toHaveLength(2);
    expect(doc.documentElement.textContent).toContain("Indel size (nt)");
    expect(doc.documentElement.textContent).toContain("Frameshift");
    expect(svg).not.toContain("class=");
    expect(svg).not.toContain("data-testid");
  });

  it("puts the templated allele beside the indel sizes for prime editing", () => {
    const doc = parse(componentSvg(createElement(SizesFigure, { record: peRecord, sample: hdrSample })));
    const plots = Array.from(doc.getElementsByTagName("svg")).slice(1);
    expect(plots.map((p) => p.getAttribute("viewBox"))).toEqual(["0 0 128 210", "0 0 640 210"]);
    expect(doc.documentElement.textContent).toContain("Prime edit");
  });
});

describe("table figure SVG", () => {
  it("draws the Outcome tab's allele table, every base as text, with nothing left off the page", () => {
    const svg = htmlComponentSvg(createElement(AlleleTable, { alleles: koSample.alleles, cutIndex: koRecord.core.guide_hit.cut_index }));
    const doc = parse(svg);
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    const texts = Array.from(doc.getElementsByTagName("text")).map((t) => t.textContent);
    expect(texts).toContain("Reference");
    const reference = koSample.alleles[0].reference_sequence.replace(/-/g, "");
    for (const base of reference.slice(0, 5)) expect(texts).toContain(base);
    expect(document.body.children.length).toBeLessThan(5); // the off-screen copy is removed
    expect(svg).not.toMatch(/class=|var\(/);
  });

  it("draws the base conversion grid", () => {
    const sample = beRecord.samples[0];
    const doc = parse(htmlComponentSvg(createElement(NucleotideQuilt, { result: sample.base_editing! })));
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(doc.documentElement.textContent).toContain("Position");
  });
});
