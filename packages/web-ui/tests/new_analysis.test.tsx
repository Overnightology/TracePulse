import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeDesign, describeHit } from "../src/features/new-analysis/describe";
import { RunAnimation } from "../src/features/new-analysis/RunAnimation";
import { runSteps, stepCeiling } from "../src/features/new-analysis/runSteps";
import { NewAnalysisPage } from "../src/features/new-analysis/NewAnalysisPage";
import { NewAnalysisRoute } from "../src/App";
import { api } from "../src/api/client";
import { mockFetch } from "./helpers";
import { koRecord } from "./fixtures";

afterEach(() => vi.unstubAllGlobals());

const HIT = { strand: "-", protospacer_start: 111, protospacer_end: 131, pam_start: 108, cut_index: 114, guide: "CTGCGCGGAGGCCACTTCTG", pam_stripped: false } as const;

function renderPage(minRunMs = 0, entry = "/new") {
  return render(
    <Tooltip.Provider>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/new" element={<NewAnalysisPage minRunMs={minRunMs} />} />
          <Route path="/analyses/:id" element={<p>Results page</p>} />
        </Routes>
      </MemoryRouter>
    </Tooltip.Provider>
  );
}

const ab1 = (name: string) => new File([new Uint8Array([65, 66, 73, 70])], name);

/** Adds edited reads and answers the question that follows them. */
function addSamples(names: string[], source: "Single-cell derived clone" | "Pool of edited cells" = "Single-cell derived clone") {
  fireEvent.change(screen.getByTestId("samples-input"), { target: { files: names.map(ab1) } });
  fireEvent.click(screen.getByRole("radio", { name: source }));
}

describe("describe helpers", () => {
  it("describes guide hits and donor designs", () => {
    expect(describeHit(HIT)).toBe("Found on − strand · cut after base 114");
    expect(describeHit({ ...HIT, strand: "+", pam_stripped: true })).toBe("Found on + strand · cut after base 114 · PAM removed");
    expect(
      describeDesign({
        donor_orientation: "antisense", left_arm_length: 40, right_arm_length: 38, ref_start: 10, ref_end: 12, insert: "TC",
        hdr_sequence: "", intended_edits: [{ reference_index: 10, ref: "G", alt: "T" }, { reference_index: 11, ref: "A", alt: "C" }], net_length_change: 0,
      })
    ).toBe("2 substitutions · +0 nt · antisense donor");
  });
});

describe("run steps", () => {
  const base = { mode: "KNOCKOUT", samples: 3, source: "CLONE", guide2: false, reverse: false, target: "", cellLine: "" } as const;

  it("lists only the steps this run takes, in the server's order", () => {
    const bare = runSteps(base);
    expect(bare[0]).toBe("Reading the reference and 3 edited traces");
    expect(bare).toContain("Quality gate and genotype of each clone");
    expect(bare.some((s) => s.includes("Ensembl") || s.includes("Cellosaurus") || s.includes("reverse"))).toBe(false);
    expect(bare.at(-1)).toBe("Saving the analysis");

    const full = runSteps({ ...base, source: "POOL", reverse: true, guide2: true, target: "ELANE", cellLine: "HAP1" });
    expect(full).toContain("Resolving ELANE in Ensembl and UniProt");
    expect(full).toContain("Looking up HAP1 in Cellosaurus and DepMap");
    expect(full).toContain("Fitting forward and reverse reads together");
    expect(full).toContain("Quality gate and outcome shares of each pool");
    expect(full.indexOf("Placing the cut on the transcript")).toBeLessThan(full.indexOf("Translating alleles: reading frame, stop codons, NMD"));
    expect(runSteps({ ...base, mode: "BASE_EDITING" })).toContain("Measuring base conversion across the protospacer");
  });

  it("advances on the clock and holds the last step until the analysis has finished", () => {
    const steps = ["one", "two", "three"];
    const states = () => [...screen.getByTestId("run-steps").querySelectorAll("li")].map((li) => li.dataset.state);
    const { rerender } = render(<RunAnimation startedAt={Date.now() - 1500} steps={steps} spanMs={3000} finished={false} />);
    expect(states()).toEqual(["done", "running", "pending"]);
    rerender(<RunAnimation startedAt={Date.now() - 9000} steps={steps} spanMs={3000} finished={false} />);
    expect(states()).toEqual(["done", "done", "running"]);
    rerender(<RunAnimation startedAt={Date.now() - 9000} steps={steps} spanMs={3000} finished />);
    expect(states()).toEqual(["done", "done", "done"]);
  });
});

describe("run steps against the server's stage", () => {
  const base = { mode: "KNOCKOUT", samples: 3, source: "CLONE", guide2: false, reverse: false, target: "", cellLine: "" } as const;

  it("lets the steps go as far as the stage the server is in, and no further", () => {
    const steps = runSteps(base);
    expect(stepCeiling(base, null)).toBe(0);
    expect(stepCeiling(base, "queued")).toBe(0);
    expect(steps[stepCeiling(base, "engine")]).toBe("Decomposing each trace into indel alleles");
    expect(steps[stepCeiling(base, "refit")]).toBe("Checking each fit and re-running the poor ones");
    // No gene was named, so the server passes through "target" without a step of its own
    expect(stepCeiling(base, "target")).toBe(stepCeiling(base, "refit"));
    expect(stepCeiling(base, "saving")).toBe(steps.length - 1);

    const named = { ...base, target: "ELANE", cellLine: "HAP1" };
    expect(runSteps(named)[stepCeiling(named, "target")]).toBe("Placing the cut on the transcript");
    expect(runSteps(named)[stepCeiling(named, "cell_line")]).toBe("Looking up HAP1 in Cellosaurus and DepMap");
  });

  it("holds the clock at the server's stage and says when the run is waiting for an engine", () => {
    const steps = ["one", "two", "three"];
    const states = () => [...screen.getByTestId("run-steps").querySelectorAll("li")].map((li) => li.dataset.state);
    const { rerender } = render(<RunAnimation startedAt={Date.now() - 9000} steps={steps} spanMs={3000} finished={false} ceiling={0} waiting />);
    expect(states()).toEqual(["running", "pending", "pending"]);
    expect(screen.getByTestId("run-animation")).toHaveTextContent("Waiting for a free analysis slot");
    rerender(<RunAnimation startedAt={Date.now() - 9000} steps={steps} spanMs={3000} finished={false} ceiling={1} />);
    expect(states()).toEqual(["done", "running", "pending"]);
    expect(screen.getByTestId("run-animation")).toHaveTextContent("Running analysis");
    // The server being ahead does not hurry the clock
    rerender(<RunAnimation startedAt={Date.now() - 500} steps={steps} spanMs={3000} finished={false} ceiling={2} />);
    expect(states()).toEqual(["running", "pending", "pending"]);
  });
});

describe("api.createAnalysis", () => {
  it("asks for a background run and follows its status to the end", async () => {
    const answers = [
      { status: "running", stage: "queued" },
      { status: "running", stage: "engine" },
      { status: "running", stage: "samples" },
      { status: "done", stage: null },
    ];
    const fetchMock = mockFetch({
      "/api/analyses/abc-123456/status": () => answers.shift(),
      "/api/analyses": { id: "abc-123456", status: "running" },
    });
    const stages: string[] = [];
    await expect(api.createAnalysis(new FormData(), (s) => stages.push(s), 5)).resolves.toEqual({ id: "abc-123456" });
    expect(stages).toEqual(["queued", "engine", "samples"]);
    const post = fetchMock.mock.calls.find(([u]) => String(u) === "/api/analyses")![1] as RequestInit;
    expect(post.headers).toEqual({ Prefer: "respond-async" });
  });

  it("fails with the error a failed run reports", async () => {
    mockFetch({
      "/api/analyses/abc-123456/status": { status: "failed", stage: null, error: { status: 422, code: "GUIDE_NOT_FOUND", message: "The guide is not in the reference" } },
      "/api/analyses": { id: "abc-123456", status: "running" },
    });
    await expect(api.createAnalysis(new FormData(), undefined, 5)).rejects.toMatchObject({
      status: 422, code: "GUIDE_NOT_FOUND", message: "The guide is not in the reference",
    });
  });

  it("stops when the server no longer knows the run", async () => {
    mockFetch({
      "/api/analyses/abc-123456/status": { __status: 404, body: { error: { code: "NOT_FOUND", message: "This analysis is no longer running. Please start it again." } } },
      "/api/analyses": { id: "abc-123456", status: "running" },
    });
    await expect(api.createAnalysis(new FormData(), undefined, 5)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("takes the answer of a server that waited for the result", async () => {
    const fetchMock = mockFetch({ "/api/analyses": { id: "abc-123456" } });
    await expect(api.createAnalysis(new FormData(), undefined, 5)).resolves.toEqual({ id: "abc-123456" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("NewAnalysisPage", () => {
  it("looks up the cell line with DepMap evidence and submits the copies", async () => {
    const fetchMock = mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/checks/cell-line": {
        query: "hap1", name: "HAP1", accession: "CVCL_Y019", depmap_id: "ACH-002475",
        ploidy: { label: "near-haploid", copies: 1, source: "literature" }, issues: [
          { level: "warning", code: "UNRELIABLE_COPY_NUMBER", message: "DepMap's copy-number profile of HAP1 is not reliable" },
        ],
      },
      "/api/analyses": { id: "abc-123456" },
    });
    renderPage();
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "ELANE" } });
    fireEvent.change(screen.getByTestId("cell-line-input"), { target: { value: "hap1" } });
    expect(await screen.findByText("HAP1 · near-haploid (literature) · CVCL_Y019 · DepMap ACH-002475")).toBeInTheDocument();
    expect(screen.getByTestId("cell-line-checks")).toHaveTextContent("not reliable");
    const lookup = fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.startsWith("/api/checks/cell-line"))!;
    expect(lookup).toContain("q=hap1");
    expect(lookup).toContain("target=ELANE");

    fireEvent.change(screen.getByTestId("locus-copies-input"), { target: { value: "0" } });
    expect(screen.getByText("A whole number from 1 to 8")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("locus-copies-input"), { target: { value: "1" } });

    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    addSamples(["A1_edit.ab1"]);
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await screen.findByText("Results page");
    const form = (fetchMock.mock.calls.find(([u]) => String(u) === "/api/analyses")![1] as RequestInit).body as FormData;
    expect(form.get("cell_line")).toBe("hap1");
    expect(form.get("locus_copies")).toBe("1");
  });

  it("says what the cell line box is for before anything is typed in it", () => {
    mockFetch({});
    renderPage();
    // The box is optional, and the rule engine names the line's ploidy from it
    expect(screen.getByText("Optional; used to name its ploidy")).toBeInTheDocument();
  });

  it("reports how many transcripts the cut reaches", async () => {
    const fetchMock = mockFetch({
      "/api/checks/transcripts": {
        coverage: {
          gene_symbol: "ELANE",
          chromosome: "19",
          cut_position: 855787,
          coding_total: 4,
          coding_hit: 3,
          coding_transcripts: [],
          other_transcripts: [],
        },
        note: {
          level: "warning",
          code: "TRANSCRIPTS_PARTIAL",
          message: "The cut is in the coding sequence of 3 of 4 transcripts of ELANE.",
        },
        message: null,
      },
    });
    renderPage();
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "GGCACGTACGAAACAGACGC" } });
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "ELANE" } });

    expect(await screen.findByText("3 of 4 transcripts cut")).toBeInTheDocument();
    expect(screen.getByTestId("transcript-checks")).toHaveTextContent("3 of 4 transcripts of ELANE");
    const lookup = fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.startsWith("/api/checks/transcripts"))!;
    expect(lookup).toContain("target=ELANE");
    expect(lookup).toContain("guide=GGCACGTACGAAACAGACGC");
  });

  it("looks the target up in the species chosen and submits it", async () => {
    const fetchMock = mockFetch({
      "/api/species": [
        { id: "homo_sapiens", label: "Human", assembly: "GRCh38", example: "ELANE or ENST…" },
        { id: "mus_musculus", label: "Mouse", assembly: "GRCm39", example: "Elane or ENSMUST…" },
      ],
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/checks/transcripts": { coverage: null, note: null, message: null },
      "/api/checks/cell-line": { query: "3t3", name: "NIH 3T3", accession: "CVCL_0594", depmap_id: null, ploidy: null, issues: [] },
      "/api/analyses": { id: "abc-123456" },
    });
    renderPage();
    const species = screen.getByLabelText("Species");
    expect(species).toHaveValue("homo_sapiens");
    await screen.findByRole("option", { name: "Mouse · GRCm39" });
    fireEvent.change(species, { target: { value: "mus_musculus" } });
    expect(screen.getByLabelText("Gene or transcript")).toHaveAttribute("placeholder", "Elane or ENSMUST…");
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "Elane" } });
    fireEvent.change(screen.getByTestId("cell-line-input"), { target: { value: "3t3" } });
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    await screen.findByText(/NIH 3T3/);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/checks/transcripts"))).toBe(true));
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.find((u) => u.startsWith("/api/checks/transcripts"))).toContain("species=mus_musculus");
    expect(urls.find((u) => u.startsWith("/api/checks/cell-line"))).toContain("species=mus_musculus");

    addSamples(["A1_edit.ab1"]);
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await screen.findByText("Results page");
    const form = (fetchMock.mock.calls.find(([u]) => String(u) === "/api/analyses")![1] as RequestInit).body as FormData;
    expect(form.get("species")).toBe("mus_musculus");
  });

  it("suggests the chosen species' own gene symbols, without their full names", async () => {
    const fetchMock = mockFetch({
      "/api/species": [
        { id: "homo_sapiens", label: "Human", assembly: "GRCh38", example: "ELANE or ENST…" },
        { id: "danio_rerio", label: "Zebrafish", assembly: "GRCz11", example: "ela2 or ENSDART…" },
      ],
      "/api/genes/suggest": { suggestions: [{ symbol: "ela2", name: "elastase 2", ensembl_gene: "ENSDARG00000001" }] },
    });
    renderPage();
    await screen.findByRole("option", { name: "Zebrafish · GRCz11" });
    fireEvent.change(screen.getByLabelText("Species"), { target: { value: "danio_rerio" } });
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "ela" } });
    await waitFor(() => expect(screen.getByTestId("gene-suggestions").querySelector('option[value="ela2"]')).toBeInTheDocument());
    expect(screen.getByTestId("gene-suggestions").querySelector('option[value="ela2"]')).not.toHaveAttribute("label");
    expect(screen.getByTestId("gene-suggestions")).not.toHaveTextContent("elastase");
    expect(fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.startsWith("/api/genes/suggest"))).toContain("q=ela&species=danio_rerio");
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "ENSDART00000001" } });
    await waitFor(() => expect(screen.getByTestId("gene-suggestions").children).toHaveLength(0));
  });

  it("offers human alone when the species list cannot be loaded", async () => {
    mockFetch({});
    renderPage();
    expect(screen.getByLabelText("Species")).toHaveValue("homo_sapiens");
    expect(screen.getByLabelText("Gene or transcript")).toHaveAttribute("placeholder", "ELANE or ENST…");
  });

  it("says nothing about transcripts until both a gene and a guide are given", async () => {
    const fetchMock = mockFetch({ "/api/checks/transcripts": { coverage: null, note: null, message: null } });
    renderPage();
    fireEvent.change(screen.getByLabelText("Gene or transcript"), { target: { value: "ELANE" } });
    await new Promise((r) => setTimeout(r, 700));
    expect(fetchMock.mock.calls.map(([u]) => String(u)).some((u) => u.startsWith("/api/checks/transcripts"))).toBe(false);
  });

  it("shows the rule engine's design checks before anything is uploaded", async () => {
    const fetchMock = mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/checks/design": { issues: [{ level: "error", code: "NO_TARGET_BASE", message: "No A in protospacer positions 4–8; ABE has nothing to edit" }] },
    });
    renderPage();
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    fireEvent.click(screen.getByRole("radio", { name: "Base editing" }));
    fireEvent.click(screen.getByRole("radio", { name: "ABE · A→G" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("ABE has nothing to edit");
    const body = JSON.parse(String((fetchMock.mock.calls.filter(([u]) => String(u) === "/api/checks/design").at(-1)![1] as RequestInit).body));
    expect(body).toMatchObject({ guide: "CTGCGCGGAGGCCACTTCTG", mode: "BASE_EDITING", editor: "ABE", window_start: 4, window_end: 8 });
  });

  it("checks the guide against the reference and submits", async () => {
    const fetchMock = mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/analyses": { id: "abc-123456" },
    });
    renderPage();
    const run = screen.getByTestId("run-analysis");
    expect(run).toBeDisabled();

    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    expect(await screen.findByText("Found on − strand · cut after base 114")).toBeInTheDocument();
    expect(run).toBeDisabled(); // no edited samples yet

    fireEvent.change(screen.getByTestId("samples-input"), { target: { files: [ab1("A1_edit.ab1")] } });
    // The reads are in, but the rule engine needs to know whether they come from a clone or a pool
    expect(screen.getByRole("radiogroup", { name: "Sample source" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(run).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Pool of edited cells" }));
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);

    expect(await screen.findByText("Results page")).toBeInTheDocument();

    const createCall = fetchMock.mock.calls.find(([url]) => String(url) === "/api/analyses")!;
    const form = (createCall[1] as RequestInit).body as FormData;
    expect(form.get("guide")).toBe("CTGCGCGGAGGCCACTTCTG");
    expect(form.get("mode")).toBe("KNOCKOUT");
    expect(form.get("reference_token")).toBe("t".repeat(24));
    expect((form.getAll("samples")[0] as File).name).toBe("A1_edit.ab1");
    expect(form.get("sample_source")).toBe("POOL");
    expect(form.get("target_goal")).toBeNull();
    expect(form.get("plate")).toBeNull();
  });

  it("fills the form from an earlier analysis to run it again with the same files and settings", async () => {
    const id = koRecord.id;
    const record = { ...koRecord, settings: { ...koRecord.settings, guide2: null, cell_line: null, locus_copies: 3, uniprot: "P08246" } };
    const fetchMock = mockFetch({
      [`/api/analyses/${id}/inputs/`]: "ABIF",
      [`/api/analyses/${id}/inputs`]: [
        { role: "reference", file_name: "elane/M1_knockout_exon2/M1_01_WT_control.ab1", name: "000_elane/M1_knockout_exon2/M1_01_WT_control.ab1" },
        { role: "sample", file_name: "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1", name: "001_elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1" },
      ],
      [`/api/analyses/${id}`]: record,
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "elane/M1_knockout_exon2/M1_01_WT_control.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/analyses": { id: "new-123456" },
    });
    renderPage(0, `/new?from=${id}`);
    expect(await screen.findByTestId("reanalysis-notice")).toHaveTextContent("Files and settings from ELANE knockout example");
    expect(screen.getByRole("heading", { level: 1, name: "TracePulse" })).toBeInTheDocument();
    expect(screen.getByTestId("guide-input")).toHaveValue("CTGCGCGGAGGCCACTTCTG");
    expect(document.getElementById("target")).toHaveValue("ELANE");
    expect(screen.getByTestId("locus-copies-input")).toHaveValue("3");
    expect(screen.getByText("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1")).toBeInTheDocument();

    // Any setting can be changed before it runs again
    fireEvent.change(screen.getByTestId("locus-copies-input"), { target: { value: "2" } });
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(await screen.findByText("Results page")).toBeInTheDocument();

    const createCall = fetchMock.mock.calls.find(([url]) => String(url) === "/api/analyses")!;
    const form = (createCall[1] as RequestInit).body as FormData;
    expect(form.get("reference_name")).toBe("elane/M1_knockout_exon2/M1_01_WT_control.ab1");
    expect((form.getAll("samples") as File[]).map((f) => f.name)).toEqual(["elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"]);
    expect(form.get("sample_source")).toBe("CLONE");
    expect(form.get("target")).toBe("ELANE");
    expect(form.get("uniprot")).toBe("P08246");
    expect(form.get("locus_copies")).toBe("2");
  });

  it("shows engine errors under the guide field", async () => {
    mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { __status: 422, body: { error: { code: "GUIDE_NOT_FOUND", message: "Guide not found on either strand" } } },
    });
    renderPage();
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "ACGTACGTACGTACGTACGT" } });
    expect(await screen.findByText("Guide not found on either strand")).toBeInTheDocument();
  });

  it("follows a background run on the page and reports its failure", async () => {
    mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/analyses/abc-123456/status": { status: "failed", stage: null, error: { status: 503, code: "ENGINE_TIMEOUT", message: "Analysis engine timed out" } },
      "/api/analyses": { id: "abc-123456", status: "running" },
    });
    renderPage(600);
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    addSamples(["A1_edit.ab1"]);
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(screen.getByTestId("run-animation")).toBeInTheDocument();
    expect(await screen.findByText("Analysis engine timed out", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("run-animation")).not.toBeInTheDocument();
  });

  it("shows HDR and base editing fields for their modes", async () => {
    mockFetch({});
    renderPage();
    fireEvent.click(screen.getByRole("radio", { name: "HDR" }));
    expect(screen.getByLabelText("Donor ssODN")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Base editing" }));
    expect(screen.getByRole("radio", { name: "CBE · C→T" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Donor ssODN")).not.toBeInTheDocument();
  });

  it("checks the pegRNA extension in prime editing mode and submits it", async () => {
    const fetchMock = mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/checks/pegrna": {
        peg_design: {
          pbs_length: 13, rtt_length: 16, rtt_homology_length: 13,
          edit: {
            donor_orientation: "antisense", left_arm_length: 40, right_arm_length: 38, ref_start: 112, ref_end: 113, insert: "T",
            hdr_sequence: "", intended_edits: [{ reference_index: 112, ref: "G", alt: "T" }], net_length_change: 0,
          },
        },
      },
      "/api/analyses": { id: "abc-123456" },
    });
    renderPage();
    fireEvent.click(screen.getByRole("radio", { name: "Prime editing" }));
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    addSamples(["A1_edit.ab1"]);
    await screen.findByText("Found on − strand · cut after base 114");
    const run = screen.getByTestId("run-analysis");
    expect(run).toBeDisabled(); // no extension yet
    fireEvent.change(screen.getByTestId("pegrna-input"), { target: { value: "AAATCCTCATCCCGGGCACTCTAGAACCC" } });
    expect(await screen.findByText("1 substitution · +0 nt · PBS 13 nt · RTT 16 nt")).toBeInTheDocument();
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(await screen.findByText("Results page")).toBeInTheDocument();
    const form = (fetchMock.mock.calls.find(([url]) => String(url) === "/api/analyses")![1] as RequestInit).body as FormData;
    expect(form.get("mode")).toBe("PRIME_EDITING");
    expect(form.get("pegrna_extension")).toBe("AAATCCTCATCCCGGGCACTCTAGAACCC");
  });

  it("keeps the run animation up for its minimum even when the analysis finishes sooner", async () => {
    let finished = 0;
    mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/analyses": () => {
        finished = Date.now();
        return { id: "abc-123456" };
      },
    });
    renderPage(600);
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    addSamples(["A1_edit.ab1"]);
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    const pressed = Date.now();
    fireEvent.click(run);
    expect(screen.getByTestId("run-animation")).toHaveTextContent("Running analysis");
    await waitFor(() => expect(finished).toBeGreaterThan(0));
    // The analysis is done, but the animation holds until its minimum has passed
    expect(screen.getByTestId("run-animation")).toBeInTheDocument();
    expect(await screen.findByText("Results page", undefined, { timeout: 2000 })).toBeInTheDocument();
    expect(Date.now() - pressed).toBeGreaterThanOrEqual(600);
  });

  it("drops the run animation at once when the analysis fails", async () => {
    mockFetch({
      "/api/uploads/reference": { token: "t".repeat(24), file_name: "wt.ab1" },
      "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 589 } },
      "/api/analyses": { __status: 500, body: { error: { code: "ENGINE_FAILED", message: "The engine stopped" } } },
    });
    renderPage(30_000);
    fireEvent.change(screen.getByTestId("reference-input"), { target: { files: [ab1("wt.ab1")] } });
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "CTGCGCGGAGGCCACTTCTG" } });
    addSamples(["A1_edit.ab1"]);
    const run = screen.getByTestId("run-analysis");
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(await screen.findByText("The engine stopped")).toBeInTheDocument();
    expect(screen.queryByTestId("run-animation")).not.toBeInTheDocument();
  });

  it("asks clone or pool only once reads are added, and has no plate or goal", () => {
    mockFetch({});
    renderPage();
    expect(screen.queryByRole("radiogroup", { name: "Sample source" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Plate layout")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Goal" })).not.toBeInTheDocument();
    addSamples(["clone_B07.ab1"]);
    expect(screen.getByRole("radio", { name: "Single-cell derived clone" })).toHaveAttribute("aria-checked", "true");
  });
});

const EXAMPLES = [
  {
    key: "M5_hdr_G214R", title: "HDR knock-in · p.Gly214Arg", summary: "Cas9 with a 100 nt ssODN installing c.640G>A.", name: "Example: HDR, ELANE p.Gly214Arg",
    mode: "HDR", sample_source: "CLONE", guide: "GTCTGCAACGGGCTAATCCA", donor: "CTGCCTCCACAGGGGGACTCCGGCAGCC", target: "ENST00000263621", species: "homo_sapiens",
    reference: "M5_hdr_G214R/M5_01_WT_control.ab1", samples: ["M5_hdr_G214R/M5_02_homozygous_knockin.ab1", "M5_hdr_G214R/M5_03_heterozygous_knockin.ab1"], zip: "M5_hdr_G214R.zip",
  },
  {
    key: "M1_knockout_exon2", title: "Knockout · single guide", summary: "Cas9 RNP at ELANE exon 2.", name: "Example: knockout, ELANE exon 2",
    mode: "KNOCKOUT", sample_source: "CLONE", guide: "CTGCGCGGAGGCCACTTCTG", target: "ENST00000263621", species: "homo_sapiens",
    reference: "M1_knockout_exon2/M1_01_WT_control.ab1", reference_reverse: "M1_knockout_exon2/M1_01_WT_control_R.ab1",
    samples: ["M1_knockout_exon2/M1_02_homozygous_del1.ab1"], zip: "M1_knockout_exon2.zip",
  },
];

/** Routes for a page that can fetch the examples; the checks the form runs on its own answer quietly. */
const exampleRoutes = (extra: Record<string, unknown> = {}) => ({
  "/examples/examples.json": EXAMPLES,
  "/examples/M5_hdr_G214R/": "ABIF",
  "/examples/M1_knockout_exon2/": "ABIF",
  "/api/uploads/reference": { token: "t".repeat(24), file_name: "M5_01_WT_control.ab1" },
  "/api/checks/guide": { guide_hit: HIT, reference: { sample_id: "wt", length: 480 } },
  "/api/checks/donor": { design: null },
  "/api/checks/design": { issues: [] },
  "/api/checks/transcripts": { issues: [] },
  "/api/species": [],
  ...extra,
});

describe("submission page", () => {
  it("shows the masthead and lists the examples with load and download links", async () => {
    mockFetch(exampleRoutes());
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "TracePulse" })).toBeInTheDocument();
    expect(screen.getByText("Analysis of genome editing outcome from Sanger sequencing data")).toBeInTheDocument();
    expect(screen.getByTestId("masthead-logo")).toHaveAttribute("role", "img");
    expect(await screen.findByText("HDR knock-in · p.Gly214Arg")).toBeInTheDocument();
    expect(screen.getByTestId("example-download-M5_hdr_G214R")).toHaveAttribute("href", "/examples/M5_hdr_G214R.zip");
    expect(screen.getByTestId("example-download-M5_hdr_G214R")).toHaveAttribute("download");
    expect(screen.getByText(/simulated reads/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /manual/i })).toHaveAttribute("href", "/manual");
  });

  it("fills the form from ?example= and says it is simulated", async () => {
    mockFetch(exampleRoutes());
    renderPage(0, "/new?example=M5_hdr_G214R");
    expect(await screen.findByTestId("example-notice")).toHaveTextContent("Loaded example: HDR knock-in · p.Gly214Arg (simulated reads)");
    expect(screen.getByTestId("guide-input")).toHaveValue("GTCTGCAACGGGCTAATCCA");
    expect(document.getElementById("donor")).toHaveValue("CTGCCTCCACAGGGGGACTCCGGCAGCC");
    expect(document.getElementById("target")).toHaveValue("ENST00000263621");
    expect(screen.getByText("M5_01_WT_control.ab1")).toBeInTheDocument();
    expect(screen.getByText("M5_03_heterozygous_knockin.ab1")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Single-cell derived clone" })).toBeChecked();
  });

  it("loads the reverse reference of the knockout example", async () => {
    mockFetch(exampleRoutes());
    renderPage(0, "/new?example=M1_knockout_exon2");
    expect(await screen.findByTestId("example-notice")).toBeInTheDocument();
    expect(screen.getByText("M1_01_WT_control_R.ab1")).toBeInTheDocument();
  });

  it("names a file it could not fetch and fills the rest", async () => {
    mockFetch(exampleRoutes({ "/examples/M5_hdr_G214R/M5_03": { __status: 404, body: {} } }));
    renderPage(0, "/new?example=M5_hdr_G214R");
    expect(await screen.findByText("Could not load M5_03_heterozygous_knockin.ab1; add it by hand")).toBeInTheDocument();
    expect(screen.getByTestId("guide-input")).toHaveValue("GTCTGCAACGGGCTAATCCA");
  });

  it("says so for an unknown example and leaves the form blank", async () => {
    mockFetch(exampleRoutes());
    renderPage(0, "/new?example=M9_gone");
    expect(await screen.findByText("There is no example called M9_gone")).toBeInTheDocument();
    expect(screen.getByTestId("guide-input")).toHaveValue("");
  });

  it("loads straight away on a blank form", async () => {
    mockFetch(exampleRoutes());
    renderPage();
    fireEvent.click(await screen.findByTestId("example-load-M5_hdr_G214R"));
    expect(await screen.findByTestId("example-notice")).toBeInTheDocument();
    expect(screen.queryByTestId("example-confirm")).not.toBeInTheDocument();
  });

  it("asks before replacing what was entered, even only a guide, and Cancel keeps it", async () => {
    mockFetch(exampleRoutes());
    renderPage();
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "ACGTACGTACGTACGTACGT" } });
    fireEvent.click(await screen.findByTestId("example-load-M5_hdr_G214R"));
    const confirm = screen.getByTestId("example-confirm");
    expect(confirm).toHaveTextContent("Replace what you have entered?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("example-confirm")).not.toBeInTheDocument();
    expect(screen.getByTestId("guide-input")).toHaveValue("ACGTACGTACGTACGTACGT");

    fireEvent.click(screen.getByTestId("example-load-M5_hdr_G214R"));
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.getByTestId("guide-input")).toHaveValue("GTCTGCAACGGGCTAATCCA"));
  });

  it("keeps the form usable when the examples cannot be fetched", async () => {
    mockFetch(exampleRoutes({ "/examples/examples.json": { __status: 404, body: {} } }));
    renderPage();
    expect(await screen.findByText("The examples could not be loaded.")).toBeInTheDocument();
    expect(screen.getByTestId("run-analysis")).toBeInTheDocument();
  });
});

describe("loading the example already on the page", () => {
  it("Replace refills the form, even with the same example", async () => {
    mockFetch(exampleRoutes());
    render(
      <Tooltip.Provider>
        <MemoryRouter initialEntries={["/new?example=M5_hdr_G214R"]}>
          <Routes>
            <Route path="/new" element={<NewAnalysisRoute />} />
          </Routes>
        </MemoryRouter>
      </Tooltip.Provider>
    );
    await waitFor(() => expect(screen.getByTestId("guide-input")).toHaveValue("GTCTGCAACGGGCTAATCCA"));
    fireEvent.change(screen.getByTestId("guide-input"), { target: { value: "ACGTACGTACGTACGTACGT" } });
    fireEvent.click(await screen.findByTestId("example-load-M5_hdr_G214R"));
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.getByTestId("guide-input")).toHaveValue("GTCTGCAACGGGCTAATCCA"));
  });
});

describe("examples, manual, history and model boxes", () => {
  it("open on the examples, keep the rest closed, and toggle on their header", async () => {
    mockFetch(exampleRoutes());
    renderPage();
    const examples = screen.getByTestId("examples-box");
    const manual = screen.getByTestId("manual-box");
    expect(examples.tagName).toBe("DETAILS");
    // Trying an example is a visitor's first step, so that box starts open
    expect(examples).toHaveAttribute("open");
    expect(manual).not.toHaveAttribute("open");
    expect(await within(examples).findByTestId("example-load-M5_hdr_G214R")).toBeInTheDocument();

    fireEvent.click(within(examples).getByText("Examples"));
    expect(examples).not.toHaveAttribute("open");
    fireEvent.click(within(manual).getByText("Manual"));
    expect(manual).toHaveAttribute("open");
  });

  it("lists the manual's chapters, each linking into the manual", () => {
    mockFetch(exampleRoutes());
    renderPage();
    const manual = screen.getByTestId("manual-box");
    fireEvent.click(within(manual).getByText("Manual"));
    expect(within(manual).getByRole("link", { name: "Before you sequence" })).toHaveAttribute("href", "/manual#before-you-sequence");
    expect(within(manual).getByRole("link", { name: "Worked example" })).toHaveAttribute("href", "/manual#worked-example");
    expect(within(manual).getByRole("link", { name: "Read the manual" })).toHaveAttribute("href", "/manual");
  });

  it("lists the latest analyses once History is opened, and links to all of them", async () => {
    const analyses = Array.from({ length: 7 }, (_, i) => ({
      id: `a${i}-000000`, name: `ELANE run ${i}`, created_at: "2026-10-01T10:00:00Z", mode: "KNOCKOUT", sample_count: 1, failed_count: 0, gene_symbol: "ELANE",
    }));
    const fetch = mockFetch({ ...exampleRoutes(), "/api/analyses": analyses });
    renderPage();
    const history = screen.getByTestId("history-box");
    expect(history).not.toHaveAttribute("open");
    expect(fetch.mock.calls.some(([u]) => String(u).startsWith("/api/analyses"))).toBe(false);

    fireEvent.click(within(history).getByText("History"));
    expect(await within(history).findByRole("link", { name: "ELANE run 0" })).toHaveAttribute("href", "/analyses/a0-000000");
    expect(within(history).getByRole("link", { name: "ELANE run 4" })).toBeInTheDocument();
    expect(within(history).queryByRole("link", { name: "ELANE run 5" })).not.toBeInTheDocument();
    expect(within(history).getByRole("link", { name: "All analyses" })).toHaveAttribute("href", "/history");
  });

  it("says so when there are no analyses yet", async () => {
    mockFetch({ ...exampleRoutes(), "/api/analyses": [] });
    renderPage();
    const history = screen.getByTestId("history-box");
    fireEvent.click(within(history).getByText("History"));
    expect(await within(history).findByText("No analyses yet.")).toBeInTheDocument();
  });

  it("links to the model settings and shows the version", () => {
    mockFetch(exampleRoutes());
    renderPage();
    const model = screen.getByTestId("model-box");
    expect(model).not.toHaveAttribute("open");
    fireEvent.click(within(model).getByText("Model"));
    expect(within(model).getByRole("link", { name: "Model settings" })).toHaveAttribute("href", "/settings/model");
    expect(screen.getByText(/^TracePulse v\d+\.\d+\.\d+$/)).toHaveClass("tp-version");
  });
});
