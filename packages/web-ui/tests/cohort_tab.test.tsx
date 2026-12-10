import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { describe, expect, it, vi } from "vitest";
import { CohortTab } from "../src/features/results/CohortTab";
import { koRecord, koSample } from "./fixtures";
import type { AnalysisRecord } from "../src/api/types";

describe("CohortTab", () => {
  const multiSampleRecord: AnalysisRecord = {
    ...koRecord,
    samples: [
      { ...koSample, sample_id: "s1", file_name: "Clone_A1.ab1" },
      { ...koSample, sample_id: "s2", file_name: "Clone_A2.ab1", knockout_score: 0.92 },
      { ...koSample, sample_id: "s3", file_name: "Clone_A3.ab1", error: { code: "ANALYSIS_FAILED", message: "Low quality signal" }, qc: null, metric_state: null },
    ],
  };

  it("renders cohort summary statistics and sample rows", () => {
    const onSelect = vi.fn();
    render(
      <Tooltip.Provider>
        <CohortTab record={multiSampleRecord} onSelectSample={onSelect} />
      </Tooltip.Provider>
    );

    expect(screen.getByText("Total samples")).toBeInTheDocument();
    expect(screen.getByText("Cohort samples (3)")).toBeInTheDocument();
    expect(screen.getByText("Clone_A1.ab1")).toBeInTheDocument();
    expect(screen.getByText("Clone_A2.ab1")).toBeInTheDocument();
    expect(screen.getByText("Clone_A3.ab1")).toBeInTheDocument();
    expect(screen.getByText("Low quality signal")).toBeInTheDocument();
  });

  it("triggers sample selection when inspect is clicked", () => {
    const onSelect = vi.fn();
    render(
      <Tooltip.Provider>
        <CohortTab record={multiSampleRecord} onSelectSample={onSelect} />
      </Tooltip.Provider>
    );

    const inspectButtons = screen.getAllByRole("button", { name: "Inspect" });
    expect(inspectButtons.length).toBe(3);
    fireEvent.click(inspectButtons[1]);
    expect(onSelect).toHaveBeenCalledWith("s2");
  });
});

describe("CohortTab numbers", () => {
  it("has no mean editing stat, and quotes awkward file names in the CSV", async () => {
    const exportModule = await import("../src/lib/export");
    const download = vi.spyOn(exportModule, "download").mockImplementation(() => undefined);
    const unreadable = { ...koSample, sample_id: "s2", file_name: 'odd, "name".ab1', qc: { ...koSample.qc!, qc_status: "FAIL_UNREADABLE" as const }, indel_distribution: { "0": 1 } };
    const record: AnalysisRecord = { ...koRecord, samples: [{ ...koSample, sample_id: "s1" }, unreadable] };
    render(
      <Tooltip.Provider>
        <CohortTab record={record} onSelectSample={() => undefined} />
      </Tooltip.Provider>
    );
    expect(screen.queryByText("Mean editing")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Export cohort CSV" }));
    const csv = download.mock.calls[0][1];
    expect(csv.split("\n")[0]).toContain(",editing,");
    expect(csv).toContain('"odd, ""name"".ab1"');
  });
});
