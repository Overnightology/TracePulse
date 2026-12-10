import { render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chromatogram } from "../src/features/results/chromatogram/Chromatogram";
import { ChromatogramTab } from "../src/features/results/chromatogram/ChromatogramTab";
import { PALETTE } from "../src/design/palette";
import { cutPoint, pointRange } from "../src/features/results/chromatogram/geometry";
import type { AnalysisRecord, RecordSample, ViewerTrace } from "../src/api/types";
import { koRecord, koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const trace: ViewerTrace = {
  sample_id: "t",
  length: 200,
  channels: { A: Array(200).fill(1), C: Array(200).fill(1), G: Array(200).fill(1), T: Array(200).fill(1) },
  base_calls: "ACGTACGTAC",
  phred_scores: Array(10).fill(40),
  peak_locations: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
};

describe("chromatogram geometry", () => {
  it("maps base windows to sample points", () => {
    expect(pointRange(trace, 2, 5)).toEqual([25, 55]);
    expect(pointRange(trace, 0, 1)).toEqual([4, 15]);
  });
  it("places the cut between peaks", () => {
    expect(cutPoint(trace, 3)).toBe(35);
    expect(cutPoint(trace, 0)).toBeNull();
  });
});

describe("ChromatogramTab", () => {
  it("renders both traces", async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a/traces/": trace });
    render(<Tooltip.Provider><ChromatogramTab record={koRecord} sample={koSample} /></Tooltip.Provider>);
    expect(await screen.findByRole("img", { name: "Reference chromatogram" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1 chromatogram" })).toBeInTheDocument();
  });

  it("shows the paired reverse read under the forward read", async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a/traces/": trace });
    const hit = { ...koRecord.core.guide_hit, strand: "+" as const };
    const record = { ...koRecord, core: { ...koRecord.core, reverse_reference: { sample_id: "r", file_name: "wt_R.ab1", base_calls: "", trace_file: "traces/reference_reverse.json", guide_hit: hit } } } as AnalysisRecord;
    const sample = { ...koSample, paired_read: { file_name: "clone1_R.ab1", trace_file: "traces/0_reverse.json", seq_offset: 0, cut_index_edited: 5, cut_index_reference: 5 } } as RecordSample;
    render(<Tooltip.Provider><ChromatogramTab record={record} sample={sample} /></Tooltip.Provider>);
    expect(await screen.findByRole("img", { name: "Reverse reference chromatogram" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "clone1_R.ab1 chromatogram" })).toBeInTheDocument();
  });
});

describe("chromatogram axes", () => {
  // The chromatogram draws to a canvas, which jsdom does not paint, so the drawing calls
  // are recorded and read back. Without this the axes could go missing unnoticed.
  function recordDrawing() {
    const calls: { op: string; args: unknown[] }[] = [];
    const styles: string[] = [];
    const ctx: Record<string, unknown> = {
      measureText: () => ({ width: 6 }),
      canvas: {},
      set strokeStyle(v: string) {
        styles.push(v);
      },
      get strokeStyle() {
        return styles[styles.length - 1] ?? "";
      },
    };
    for (const op of [
      "setTransform", "clearRect", "fillRect", "beginPath", "moveTo", "lineTo", "stroke", "fill",
      "quadraticCurveTo", "fillText", "save", "restore", "translate", "rotate", "setLineDash", "closePath",
    ]) {
      ctx[op] = (...args: unknown[]) => calls.push({ op, args });
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    return { calls, styles };
  }

  it("draws both axes and names what they are", () => {
    const { calls } = recordDrawing();
    render(
      <Tooltip.Provider>
        <Chromatogram trace={trace} startBase={0} endBase={9} cutBase={null} highlight={null} label="Edited" />
      </Tooltip.Provider>
    );

    const titles = calls.filter((c) => c.op === "fillText").map((c) => String(c.args[0]));
    expect(titles).toContain("Base position (numbered above)");
    expect(titles).toContain("Signal");

    // The y axis is drawn as a vertical move-then-line at the same x, and the x axis
    // continues from its foot to the right edge
    const moves = calls.filter((c) => c.op === "moveTo");
    const lines = calls.filter((c) => c.op === "lineTo");
    expect(moves.some((m) => Number(m.args[0]) > 20 && Number(m.args[0]) < 24)).toBe(true);
    expect(lines.length).toBeGreaterThan(1);
  });

  it("draws the axes in the text colour, not as gridlines", () => {
    const { styles } = recordDrawing();
    render(
      <Tooltip.Provider>
        <Chromatogram trace={trace} startBase={0} endBase={9} cutBase={null} highlight={null} label="Edited" />
      </Tooltip.Provider>
    );
    expect(styles).toContain(PALETTE.ink);
  });
});
