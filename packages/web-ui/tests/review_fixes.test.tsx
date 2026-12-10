import { render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PairedRead, ViewerTrace } from "../src/api/types";
import { reverseViews } from "../src/features/results/chromatogram/views";
import { ResultsPage } from "../src/features/results/ResultsPage";
import { koRecord, koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const trace = (n: number): ViewerTrace =>
  ({ base_calls: "A".repeat(n), peak_locations: Array.from({ length: n }, (_, i) => i * 10), channels: { A: [], C: [], G: [], T: [] } }) as unknown as ViewerTrace;

describe("reverse read", () => {
  const pair = { seq_offset: 0, cut_index_edited: 150, file_name: "r.ab1", trace_file: "traces/r.json" } as unknown as PairedRead;
  const hit = { cut_index: 150, protospacer_start: 133, protospacer_end: 153, pam_start: 153 } as never;

  it("moves the other way when the forward window moves, and subtracts with it", () => {
    const [, still] = reverseViews(pair, hit, trace(400), trace(400));
    const [, moved] = reverseViews(pair, hit, trace(400), trace(400), 60, undefined, 10, true);
    expect(moved.view.startBase).toBe(still.view.startBase - 10);
    expect(still.view.diffRefTrace).toBeNull();
    expect(moved.view.diffRefTrace).not.toBeNull();
  });
});

describe("Cohort tab", () => {
  it("does not sit under one sample's picker and summary", async () => {
    const record = { ...koRecord, samples: [koSample, { ...koSample, sample_id: "s2", file_name: "second.ab1" }] };
    mockFetch({ "/api/analyses/mug12rka-9c156a": record });
    render(
      <Tooltip.Provider>
        <MemoryRouter initialEntries={["/analyses/mug12rka-9c156a?tab=cohort"]}>
          <Routes>
            <Route path="/analyses/:id" element={<ResultsPage />} />
          </Routes>
        </MemoryRouter>
      </Tooltip.Provider>
    );
    expect(await screen.findByRole("tab", { name: "Cohort (2)" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Sample")).toBeNull();
    expect(screen.queryByText("Knockout score")).toBeNull();
  });
});

describe("a read that failed QC", () => {
  it("is not interpreted: no numbers in the summary, no alleles on the Outcome tab", async () => {
    const { summaryStats } = await import("../src/features/results/SummaryStrip");
    const failed = {
      ...koSample,
      qc: { ...koSample.qc!, qc_status: "FAIL_UNREADABLE", reasons: ["[qc_status] Severe SNR collapse (5.3 < 10.0)", "[clone_action] read again"] },
    } as typeof koSample;
    const stats = summaryStats(koRecord, failed);
    expect(stats.filter((s) => s.label !== "QC").every((s) => s.value === "–")).toBe(true);
    expect(stats.find((s) => s.label === "QC")?.value).toBe("Fail");

    const record = { ...koRecord, samples: [failed] };
    mockFetch({ "/api/analyses/mug12rka-9c156a": record });
    render(
      <Tooltip.Provider>
        <MemoryRouter initialEntries={["/analyses/mug12rka-9c156a"]}>
          <Routes>
            <Route path="/analyses/:id" element={<ResultsPage />} />
          </Routes>
        </MemoryRouter>
      </Tooltip.Provider>
    );
    expect(await screen.findByTestId("failed-read")).toHaveTextContent("Severe SNR collapse (5.3 < 10.0)");
    expect(screen.queryByTestId("allele-row")).toBeNull();
  });
});
