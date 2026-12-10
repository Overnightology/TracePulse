import { render, screen, within } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultsPage } from "../src/features/results/ResultsPage";
import { summaryStats } from "../src/features/results/SummaryStrip";
import { beRecord, beSample, hdrRecord, hdrSample, koRecord, koSample, peRecord } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("summaryStats", () => {
  it("puts a clone's genotype first, with its confidence", () => {
    const [genotype] = summaryStats(koRecord, koSample);
    expect(genotype).toMatchObject({ label: "Genotype", value: "Mixed population", detail: "Confidence 100.0%" });
  });
  it("gives a pool no genotype", () => {
    const pool = { ...koRecord, settings: { ...koRecord.settings, sample_source: "POOL" } } as typeof koRecord;
    expect(summaryStats(pool, koSample).map((s) => s.label)).not.toContain("Genotype");
  });
  it("gives a read that failed QC no genotype", () => {
    const failed = { ...koSample, qc: { ...koSample.qc!, qc_status: "FAIL_UNREADABLE" } } as typeof koSample;
    expect(summaryStats(koRecord, failed).map((s) => s.label)).not.toContain("Genotype");
  });
  it("knockout", () => {
    const stats = summaryStats(koRecord, koSample).slice(1);
    expect(stats.map((s) => s.label)).toEqual(["Editing", "Knockout score", "Top allele", "QC"]);
    expect(stats[0].value).toBe("96.8%");
    expect(stats[1].value).toBe("80.1%");
    expect(stats[2].value).toBe("−1 del");
    expect(stats[3]).toMatchObject({ value: "Pass", tone: "ok" });
    expect(stats[3].detail).toBeUndefined();
  });
  it("base editing", () => {
    expect(summaryStats(beRecord, beSample).slice(1).map((s) => [s.label, s.value])).toEqual([
      ["Target conversion", "60.0%"], ["Bystander max", "2.0%"], ["Indels", "96.8%"], ["QC", "Pass"],
    ]);
  });
  it("HDR", () => {
    expect(summaryStats(hdrRecord, hdrSample).slice(1).map((s) => [s.label, s.value])).toEqual([
      ["HDR", "34.0%"], ["Indels", "26.0%"], ["Unedited", "40.0%"], ["QC", "Pass"],
    ]);
  });
  it("dual-guide excision", () => {
    const sample = { ...koSample, excision_fraction: 0.62 } as typeof koSample;
    expect(summaryStats(koRecord, sample).slice(1).map((s) => s.label)).toEqual(["Excision", "Editing", "Knockout score", "QC"]);
    expect(summaryStats(koRecord, sample)[1].value).toBe("62.0%");
  });
  it("prime editing", () => {
    expect(summaryStats(peRecord, hdrSample).slice(1).map((s) => [s.label, s.value])).toEqual([
      ["Prime edit", "34.0%"], ["Indels", "26.0%"], ["Unedited", "40.0%"], ["QC", "Pass"],
    ]);
  });
});

describe("ResultsPage", () => {
  function renderAt(url: string) {
    return render(
      <Tooltip.Provider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/analyses/:id" element={<ResultsPage />} />
          </Routes>
        </MemoryRouter>
      </Tooltip.Provider>
    );
  }

  it("renders the summary and the quality tab", async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a": koRecord });
    renderAt("/analyses/mug12rka-9c156a?tab=quality");
    expect(await screen.findByRole("heading", { name: "ELANE knockout example" })).toBeInTheDocument();
    expect(screen.getByText("Knockout score")).toBeInTheDocument();
    expect(screen.getByText("Mean Phred")).toBeInTheDocument();
    expect(screen.getByText("39.4")).toBeInTheDocument();
    expect(screen.getByText("QC measured on bases 19–105")).toBeInTheDocument();
    const crumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumb).getByRole("link", { name: "History" })).toHaveAttribute("href", "/history");
    expect(within(crumb).getByText("ELANE knockout example")).toHaveAttribute("aria-current", "page");
  });

  it("opens on the logo masthead, whose name leads home, under the analysis's own heading", async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a": koRecord });
    renderAt("/analyses/mug12rka-9c156a");
    expect(screen.getByTestId("masthead-logo")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "ELANE knockout example" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "TracePulse" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "TracePulse" })).toHaveAttribute("href", "/");
  });

  it("keeps the masthead while loading and when the analysis is missing", async () => {
    mockFetch({ "/api/analyses/gone": { __status: 404, body: { error: { code: "NOT_FOUND", message: "Analysis not found" } } } });
    renderAt("/analyses/gone");
    expect(screen.getByTestId("masthead-logo")).toBeInTheDocument();
    expect(await screen.findByText("Analysis not found")).toBeInTheDocument();
    expect(screen.getByTestId("masthead-logo")).toBeInTheDocument();
  });

  it("names a non-human target's species beside the gene", async () => {
    const mouse = { ...koRecord, target: { ...koRecord.target, gene_symbol: "Elane", species: "mus_musculus" } };
    mockFetch({ "/api/analyses/mug12rka-9c156a": mouse });
    renderAt("/analyses/mug12rka-9c156a?tab=quality");
    expect(await screen.findByText(/Elane \(Mus musculus\)/)).toBeInTheDocument();
  });

  it("shows a human target's gene alone, as before", async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a": koRecord });
    renderAt("/analyses/mug12rka-9c156a?tab=quality");
    await screen.findByRole("heading", { name: "ELANE knockout example" });
    expect(screen.queryByText(/Homo sapiens/)).not.toBeInTheDocument();
  });

  it("shows sample errors instead of results", async () => {
    const failed = { ...koRecord, samples: [{ ...koSample, error: { code: "UNREADABLE_FILE", message: "bad.ab1 is not a readable .ab1 file" }, qc: null, metric_state: null }] };
    mockFetch({ "/api/analyses/x-000000": failed });
    renderAt("/analyses/x-000000");
    expect(await screen.findByRole("alert")).toHaveTextContent("bad.ab1 is not a readable .ab1 file");
  });
});
