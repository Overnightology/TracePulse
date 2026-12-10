import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecordSample } from "../src/api/types";
import { IssueNotices } from "../src/features/results/IssueNotices";
import { QualityTab } from "../src/features/results/QualityTab";
import { Assessment } from "../src/features/results/outcome/AssessmentCard";
import { koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const wrap = (ui: ReactNode) => render(<Tooltip.Provider>{ui}</Tooltip.Provider>);

describe("IssueNotices", () => {
  it("lists errors before warnings", () => {
    wrap(<IssueNotices issues={[
      { level: "warning", code: "GUIDE_GC", message: "Guide GC content is 20%" },
      { level: "error", code: "CONTROL_EDITED", message: "NTC is edited" },
    ]} />);
    const notes = screen.getAllByText(/GC content|NTC/);
    expect(notes.map((n) => n.textContent)).toEqual(["NTC is edited", "Guide GC content is 20%"]);
    expect(screen.getByRole("alert")).toHaveTextContent("NTC is edited");
  });
});

describe("QualityTab additions", () => {
  it("shows the rescue protocol and the fit re-run", () => {
    const sample = {
      ...koSample,
      rescue: { failure_mode: "EARLY_DYE_BLOB", title: "Unincorporated dye near the start of the read", steps: ["Ask for cleanup.", "Move the primer."], redesign_primers: true },
      dsp_retry: { shift_range: [-30, 20], window_length: 36, reason: "", r_squared_before: 0.55, r_squared_after: 0.81, improved: true },
    } as RecordSample;
    wrap(<QualityTab recordId="abc" sample={sample} />);
    expect(screen.getByText("Unincorporated dye near the start of the read")).toBeInTheDocument();
    expect(screen.getByText("Move the primer.")).toBeInTheDocument();
    expect(screen.getByText(/Fit re-run/)).toHaveTextContent("R² 0.55 → 0.81");
  });
});

describe("QualityTab reasons", () => {
  it("lists the rule engine's reasons but never its clone action", () => {
    wrap(<QualityTab recordId="abc" sample={koSample} />);
    expect(screen.getByText("High analytical quality (SNR 22.2, Phred 39.4, R² 0.90)")).toBeInTheDocument();
    expect(screen.queryByText("Polyclonal mosaic population")).not.toBeInTheDocument();
  });
});

describe("QualityTab metric checks", () => {
  const check = (key: string, value: number, status: string, warn: number, fail: number | null, direction = "min") => ({ key, value, status, warn, fail, direction });
  it("shows each metric against the rule engine's thresholds and explains a pass by exception", () => {
    const qc = {
      ...koSample.qc!,
      qc_status: "PASS",
      reasons: ["[qc_status] High-confidence compound heterozygous KO deconvolution (R² 0.93, SNR 14.0)"],
      metric_checks: [
        check("mean_phred_score", 27, "warn", 30, 20),
        check("peak_spacing_stdev", 5.4, "fail", 3, 5, "max"),
        check("uncalled_secondary_peaks_ratio", 0.4, "warn", 0.25, null, "max"),
      ],
    };
    wrap(<QualityTab recordId="abc" sample={{ ...koSample, qc } as RecordSample} />);
    const row = (label: string) => screen.getByText(label).closest("tr")!;
    expect(row("Mean Phred")).toHaveTextContent("≥ 30.0 · fail < 20.0Marginal");
    expect(row("Peak spacing SD")).toHaveTextContent("≤ 3.00 · fail > 5.00Fail");
    expect(row("Secondary peaks")).toHaveTextContent("< 25.0%Marginal");
    expect(screen.getByText(/Passed despite a marginal metric: High-confidence compound heterozygous KO/)).toBeInTheDocument();
  });
});

describe("QualityTab paired reads", () => {
  it("compares the forward and reverse fits", () => {
    const sample = {
      ...koSample,
      paired_read: { file_name: "clone1_R.ab1", trace_file: "t", seq_offset: 0, cut_index_edited: 1, cut_index_reference: 1 },
      paired_concordance: {
        agree: false,
        forward: { r_squared: 0.93, frameshift: 0.97, edited: 0.97 },
        reverse: { r_squared: 0.9, frameshift: 0.5, edited: 0.5 },
        issues: [{ level: "warning", code: "PAIRED_DISCORDANT", message: "The forward and reverse reads disagree on the +1 allele (47% forward, 0% reverse)" }],
      },
    } as RecordSample;
    wrap(<QualityTab recordId="abc" sample={sample} />);
    expect(screen.getByText("clone1_R.ab1").closest("tr")).toHaveTextContent("0.90050.0%50.0%");
    expect(screen.getByText(/disagree on the \+1 allele/)).toBeInTheDocument();
  });
});

describe("Assessment", () => {
  it("requests an assessment and flags unverified claims", async () => {
    mockFetch({
      "/api/analyses/abc/samples/s1/assessment": { text: "## Summary\nKnockout.", model: "claude-opus-5", created_at: "", grounded: false, issues: ["99% is not in the assessment"] },
    });
    wrap(<Assessment recordId="abc" sample={{ ...koSample, sample_id: "s1" } as RecordSample} />);
    fireEvent.click(screen.getByRole("button", { name: "Write assessment" }));
    expect(await screen.findByText("Unverified claims")).toBeInTheDocument();
    expect(screen.getByText("99% is not in the assessment")).toBeInTheDocument();
    expect(screen.getByText(/Knockout\./)).toBeInTheDocument();
  });

  it("shows why no assessment can be written", async () => {
    mockFetch({ "/api/analyses/abc/samples/s1/assessment": { __status: 503, body: { error: { code: "LLM_NOT_CONFIGURED", message: "The assessment model is unavailable in offline mode" } } } });
    wrap(<Assessment recordId="abc" sample={{ ...koSample, sample_id: "s1" } as RecordSample} />);
    fireEvent.click(screen.getByRole("button", { name: "Write assessment" }));
    expect(await screen.findByText("The assessment model is unavailable in offline mode")).toBeInTheDocument();
  });
});
