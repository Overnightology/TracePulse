import { render, screen, within } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportPage } from "../src/features/report/ReportPage";
import { ExportTab } from "../src/features/results/ExportTab";
import { koRecord, koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const ID = "mug12rka-9c156a";

function renderReport(record: unknown, sample = "s1") {
  mockFetch({
    [`/api/analyses/${ID}/traces`]: { __status: 404, body: { error: { code: "NOT_FOUND", message: "no trace" } } },
    [`/api/analyses/${ID}/structures`]: { uniprot: null, structures: [], predicted: null },
    [`/api/analyses/${ID}`]: record,
  });
  return render(
    <Tooltip.Provider>
      <MemoryRouter initialEntries={[`/analyses/${ID}/report?sample=${sample}`]}>
        <Routes>
          <Route path="/analyses/:id/report" element={<ReportPage />} />
        </Routes>
      </MemoryRouter>
    </Tooltip.Provider>
  );
}

const fact = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

describe("ReportPage", () => {
  it("records how the analysis was run: version, files, guide and parameters", async () => {
    renderReport({ ...koRecord, software: { version: "2.0.61", commit: "b1f9b62" } });
    await screen.findByTestId("report");
    expect(fact("TracePulse version")).toHaveTextContent("v2.0.61 (b1f9b62)");
    expect(fact("Reference")).toHaveTextContent("elane/M1_knockout_exon2/M1_01_WT_control.ab1");
    expect(fact("Edited sample")).toHaveTextContent("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1");
    expect(fact("sgRNA (5′→3′)")).toHaveTextContent("CTGCGCGGAGGCCACTTCTG");
    expect(fact("PAM")).toHaveTextContent("NGG");
    expect(fact("Guide on reference")).toHaveTextContent("- strand");
    expect(fact("Guide on reference")).toHaveTextContent("cut after base 114");
    expect(fact("Indel range fitted")).toHaveTextContent("-15 to +10 nt");
    expect(fact("Transcript")).toHaveTextContent("ENST00000263621");
  });

  it("opens with the TracePulse name and logo", async () => {
    const { container } = renderReport(koRecord);
    await screen.findByTestId("report");
    const brand = screen.getByLabelText("TracePulse");
    expect(brand).toHaveTextContent("TracePulse");
    expect(brand.querySelector("svg.tp-mark")).toHaveAttribute("width", "56");
    expect(container.querySelector(".tp-report-head")?.firstElementChild).toBe(brand);
  });

  it("says when an analysis predates recorded versions", async () => {
    renderReport(koRecord);
    await screen.findByTestId("report");
    expect(fact("TracePulse version")).toHaveTextContent("Not recorded");
  });

  it("draws the results with the Outcome page's own figures and lists every QC metric", async () => {
    const { container } = renderReport({ ...koRecord, software: { version: "2.0.61", commit: "b1f9b62" } });
    await screen.findByTestId("report");
    // The same allele table and indel histogram as the Outcome tab, axes included
    expect(container.querySelector(".tp-alleles")).not.toBeNull();
    expect(screen.getAllByTestId("indel-bar").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".tp-hist .tp-axis-line")).toHaveLength(2);
    const metrics = screen.getByText("Metrics").closest("section")!;
    for (const m of ["Mean Phred", "Lowest window", "Signal to noise", "Peak spacing SD", "Secondary peaks", "Model fit R²"]) {
      expect(within(metrics).getByText(m)).toBeInTheDocument();
    }
    expect(screen.queryByText("Rescue primers")).not.toBeInTheDocument(); // interactive, not for print
  });
});

// Eleven samples from one plate, the second of which failed
const batch = {
  ...koRecord,
  name: "CSF3R plate",
  samples: Array.from({ length: 11 }, (_, i) =>
    i === 1
      ? { ...koSample, sample_id: `s${i + 1}`, file_name: `CSF3R_${i + 1}.ab1`, error: { code: "LOW_QUALITY", message: "Read too noisy to analyse" } }
      : { ...koSample, sample_id: `s${i + 1}`, file_name: `CSF3R_${i + 1}.ab1` }
  ),
};

describe("ReportPage with every sample", () => {
  it("gives the run and design once, then one section per sample in upload order", async () => {
    const { container } = renderReport(batch, "all");
    await screen.findByTestId("report");
    expect(screen.getAllByText("TracePulse version", { selector: "dt" })).toHaveLength(1);
    expect(screen.getAllByText("sgRNA (5′→3′)", { selector: "dt" })).toHaveLength(1);
    const sections = container.querySelectorAll(".tp-report-sample");
    expect(sections).toHaveLength(11);
    sections.forEach((section, i) => {
      expect(section.querySelector("h2")).toHaveTextContent(`CSF3R_${i + 1}.ab1`);
      expect(within(section as HTMLElement).getByText("Edited sample", { selector: "dt" }).nextElementSibling).toHaveTextContent(`CSF3R_${i + 1}.ab1`);
    });
    expect(screen.getByText("11 samples")).toBeInTheDocument();
    expect(screen.queryByText(/more in this analysis/)).not.toBeInTheDocument();
  });

  it("shows a failed sample's error in its own section and the results for the rest", async () => {
    const { container } = renderReport(batch, "all");
    await screen.findByTestId("report");
    const sections = container.querySelectorAll(".tp-report-sample");
    expect(within(sections[1] as HTMLElement).getByRole("alert")).toHaveTextContent("Read too noisy to analyse");
    expect(sections[1].querySelector(".tp-alleles")).toBeNull();
    expect(sections[0].querySelector(".tp-alleles")).not.toBeNull();
    expect(container.querySelectorAll(".tp-report-sample .tp-alleles")).toHaveLength(10);
  });

  it("names the saved file after the analysis", async () => {
    renderReport(batch, "all");
    await screen.findByTestId("report");
    expect(document.title).toBe("CSF3R plate report");
  });
});

describe("ExportTab report buttons", () => {
  const renderTab = (record: typeof koRecord) =>
    render(
      <Tooltip.Provider>
        <ExportTab record={record} sample={record.samples[0]} />
      </Tooltip.Provider>
    );

  it("opens one report holding every sample when the analysis has more than one", () => {
    const open = vi.fn(() => ({}) as Window);
    vi.stubGlobal("open", open);
    renderTab(batch as typeof koRecord);
    screen.getByRole("button", { name: "Report PDF, all 11 samples" }).click();
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/analyses\/mug12rka-9c156a\/report\?sample=all$/), "_blank");
  });

  it("offers only the single report for a one-sample analysis", () => {
    renderTab(koRecord);
    expect(screen.getByRole("button", { name: "Report PDF" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /all \d+ samples/ })).not.toBeInTheDocument();
  });
});

describe("ReportPage theme", () => {
  it("is light while open, whatever the app's theme, and gives the theme back on leaving", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    const view = renderReport(koRecord);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    view.unmount();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    document.documentElement.removeAttribute("data-theme");
  });
});
