import { render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlleleTable } from "../src/features/results/outcome/AlleleTable";
import { ConsequenceList } from "../src/features/results/outcome/ConsequenceList";
import { alleleCells, cutColumn, toCells } from "../src/features/results/outcome/cells";
import { EditFractionPlot } from "../src/features/results/outcome/EditFractionPlot";
import { IndelHistogram } from "../src/features/results/outcome/IndelHistogram";
import { VirtualGel } from "../src/features/results/RescuePrimers";
import { BaseEditTable, NucleotideQuilt } from "../src/features/results/outcome/NucleotideQuilt";
import { OutcomeTab } from "../src/features/results/outcome/OutcomeTab";
import { StructureViewer } from "../src/features/results/outcome/StructureViewer";
import { mockFetch } from "./helpers";
import type { RecordSample } from "../src/api/types";
import { beRecord, beSample, hdrRecord, hdrSample, koRecord, koSample, peRecord } from "./fixtures";

const wrap = (ui: ReactNode) => render(<Tooltip.Provider>{ui}</Tooltip.Provider>);

describe("toCells", () => {
  it("marks deletions, substitutions and insertions", () => {
    expect(toCells("GTACGT", "GTA--T").map((c) => c.kind)).toEqual(["match", "match", "match", "del", "del", "match"]);
    const ins = toCells("GTA-CGT", "GTAACGT");
    expect(ins).toHaveLength(6);
    expect(ins[2].inserted).toBe("A");
    expect(toCells("GTACGT", "GTTCGT")[2].kind).toBe("sub");
  });
});

describe("alleleCells", () => {
  const show = (cells: { base: string }[]) => cells.map((c) => c.base).join("");

  it("pushes the rest of a read right by its inserted bases, leaving deletions in place", () => {
    const plus1 = alleleCells({ reference_sequence: "GTA-CGT", aligned_sequence: "GTAACGT" });
    expect(show(plus1)).toBe("GTAACGT");
    expect(plus1.map((c) => c.kind)).toEqual(["match", "match", "match", "ins", "match", "match", "match"]);
    expect(show(alleleCells({ reference_sequence: "GTA--CGT", aligned_sequence: "GTATTCGT" }))).toBe("GTATTCGT");
    // A deletion keeps its place under the reference, with no extra column
    expect(show(alleleCells({ reference_sequence: "GTACGT", aligned_sequence: "GT--GT" }))).toBe("GT––GT");
    // The cut after reference base 3 falls before the inserted base
    expect(cutColumn(plus1, 3)).toBe(3);
    expect(cutColumn(plus1, 4)).toBe(5);
  });

  it("keeps bases inserted before the first reference base", () => {
    expect(show(alleleCells({ reference_sequence: "-ACG", aligned_sequence: "TACG" }))).toBe("TACG");
  });
});

describe("AlleleTable", () => {
  it("renders one row per allele with the cut marker", () => {
    const { container } = wrap(<AlleleTable alleles={koSample.alleles} cutIndex={114} />);
    expect(screen.getAllByTestId("allele-row")).toHaveLength(3);
    expect(screen.getByText("−1 del")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
    const table = container.querySelector(".tp-alleles")!;
    expect(table.querySelectorAll(".is-cut").length).toBe(4); // reference + 3 alleles
    // The +1 read carries its inserted base right of the cut and runs one base longer;
    // the reference and the other reads are unchanged
    expect(table.querySelectorAll(".is-ins").length).toBe(1);
    expect(table.querySelector(".is-ins")).toHaveClass("is-cut");
    // The key under the table names each mark
    expect(screen.getByText("Deleted base")).toBeInTheDocument();
    expect(screen.getByText("Inserted base")).toBeInTheDocument();
    const lengths = [...container.querySelectorAll(".tp-alleles-row:not(.tp-alleles-row--other) .tp-alleles-seq")].map((e) => e.children.length);
    expect(lengths).toEqual([40, 40, 41, 40]); // reference, −1, +1, unedited
  });
});

describe("IndelHistogram", () => {
  it("draws a bar per shift in range", () => {
    wrap(<IndelHistogram distribution={koSample.indel_distribution} />);
    expect(screen.getAllByTestId("indel-bar")).toHaveLength(26);
    expect(screen.queryByTestId("templated-bar")).not.toBeInTheDocument();
  });

  it("scales the axis to the tallest bar, rounded up to a readable top", () => {
    const top = (distribution: Record<string, number>) => {
      const { container, unmount } = wrap(<IndelHistogram distribution={distribution} />);
      const labels = [...container.querySelectorAll("text.tp-axis")].map((t) => t.textContent).filter((t) => t?.endsWith("%"));
      unmount();
      return labels;
    };
    expect(top({ "0": 0.1, "+8": 0.01 })).toEqual(["0%", "5%", "10%"]);
    expect(top({ "0": 0.13 })).toEqual(["0%", "10%", "20%"]);
    expect(top({ "-1": 0.47, "0": 0.12 })).toEqual(["0%", "25%", "50%"]);
    expect(top({ "-1": 0.99 })).toEqual(["0%", "50%", "100%"]);
    expect(top({ "0": 0.02 })).toEqual(["0%", "1%", "2%"]);
    expect(top({})).toEqual(["0%", "50%", "100%"]);
  });

  it("draws the tallest bar to the top of a nearly full axis", () => {
    const { container } = wrap(<IndelHistogram distribution={{ "-1": 0.4 }} />);
    const bar = [...container.querySelectorAll("[data-testid=indel-bar]")].find((b) => Number(b.getAttribute("height")) > 0)!;
    const plotHeight = 210 - 12 - 46;
    expect(Number(bar.getAttribute("height"))).toBeCloseTo(plotHeight, 1); // 40% on a 40% axis
  });
});

describe("EditFractionPlot", () => {
  it("plots the templated edit on its own, labelled and with its share", () => {
    wrap(<EditFractionPlot label="Prime edit" value={0.46} />);
    const bar = screen.getByTestId("edit-fraction-bar");
    expect(bar.querySelector("title")?.textContent).toBe("Prime edit: 46.0%");
    expect(screen.getByText("Prime edit")).toBeInTheDocument();
    expect(screen.getByText("46.0%")).toBeInTheDocument();
  });

  it("runs to 100 percent, like the figure beside it", () => {
    const { container } = wrap(<EditFractionPlot label="HDR" value={0.2} />);
    const labels = [...container.querySelectorAll("text.tp-axis")].map((t) => t.textContent);
    expect(labels).toEqual(expect.arrayContaining(["0%", "50%", "100%"]));
  });

  it("draws a small edit as the sliver it is, not scaled up to fill the frame", () => {
    const { container } = wrap(<EditFractionPlot label="Prime edit" value={0.02} />);
    const bar = container.querySelector("[data-testid=edit-fraction-bar]")!;
    const plotHeight = 210 - 12 - 46; // H minus the top and bottom padding
    expect(Number(bar.getAttribute("height"))).toBeCloseTo(0.02 * plotHeight, 1);
  });
});

describe("chart axes", () => {
  // Every chart names what its axes are, and draws them in the text colour rather than as
  // gridlines, so a reader is never left guessing what a bar height means.
  const charts: [string, React.ReactElement, [string, string]][] = [
    ["indel sizes", <IndelHistogram distribution={koSample.indel_distribution} />, ["Indel size (nt)", "Share of reads"]],
    ["the intended edit", <EditFractionPlot label="Prime edit" value={0.46} />, ["Intended edit", "Share of reads"]],
    ["the virtual gel", <VirtualGel productSize={480} sample={koSample} />, ["Lane", "Fragment size (bp)"]],
  ];

  it.each(charts)("%s draws both axes and names them", (_name, ui, expected) => {
    const { container } = wrap(ui);
    expect(container.querySelectorAll(".tp-axis-line")).toHaveLength(2);
    expect([...container.querySelectorAll(".tp-axis-title")].map((t) => t.textContent)).toEqual(expected);
  });
});

describe("NucleotideQuilt", () => {
  it("prints percentages and marks the target cell", () => {
    const { container } = wrap(<NucleotideQuilt result={beSample.base_editing!} />);
    expect(screen.getByText("60")).toBeInTheDocument();
    expect(container.querySelectorAll(".is-target").length).toBe(4); // A/C/G/T cells at the target column
    // Every cell shows a number; bases under 0.5% read as 0 rather than a blank box
    expect([...container.querySelectorAll(".tp-quilt-cell")].every((c) => /^\d+$/.test(c.textContent ?? ""))).toBe(true);
  });
});

describe("the two base-editing measures", () => {
  // The grid is each dye's share of the edited read; the table is the EditR-style conversion,
  // corrected against the control. They differ, so each says which one it is.
  it("captions the grid as uncorrected", () => {
    wrap(<NucleotideQuilt result={beSample.base_editing!} />);
    expect(screen.getByText("Share of all four signals, not corrected for the control")).toBeInTheDocument();
  });

  it("names the table's conversion as corrected against the control and explains it", () => {
    wrap(<BaseEditTable result={beSample.base_editing!} />);
    expect(screen.getByRole("columnheader", { name: /Converted vs control/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About Converted vs control" })).toBeInTheDocument();
  });
});

describe("OutcomeTab", () => {
  it("shows the quilt for base editing and no allele table", () => {
    wrap(<OutcomeTab record={beRecord} sample={beSample} />);
    expect(screen.getByText("Base conversion")).toBeInTheDocument();
    expect(screen.queryByText("Alleles")).not.toBeInTheDocument();
  });
  it("shows the HDR breakdown and intended edits", () => {
    wrap(<OutcomeTab record={hdrRecord} sample={hdrSample} />);
    expect(screen.getByText("HDR outcome")).toBeInTheDocument();
    expect(screen.getByText("Base 150 G>T")).toBeInTheDocument();
  });
  it("shows the prime editing breakdown with the pegRNA design", () => {
    wrap(<OutcomeTab record={peRecord} sample={hdrSample} />);
    expect(screen.getByText("Prime editing outcome")).toBeInTheDocument();
    expect(screen.queryByText("HDR outcome")).not.toBeInTheDocument();
    expect(screen.getByText(/PBS 13 nt · RTT 16 nt/)).toBeInTheDocument();
  });
  it("plots the prime edit beside the indel sizes, both kept", () => {
    wrap(<OutcomeTab record={peRecord} sample={hdrSample} />);
    expect(screen.getByTestId("edit-fraction-bar").querySelector("title")?.textContent).toBe("Prime edit: 34.0%");
    expect(screen.getAllByTestId("indel-bar")).toHaveLength(26);
  });
  it("labels the left plot HDR in a donor run", () => {
    wrap(<OutcomeTab record={hdrRecord} sample={hdrSample} />);
    expect(screen.getByTestId("edit-fraction-bar").querySelector("title")?.textContent).toBe("HDR: 34.0%");
  });
  it("shows the indel figure alone in a knockout run", () => {
    wrap(<OutcomeTab record={koRecord} sample={koSample} />);
    expect(screen.queryByTestId("edit-fraction-bar")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("indel-bar")).toHaveLength(26);
  });
});

describe("ConsequenceList", () => {
  const edit = { kind: "SUBSTITUTION", location: "CDS", read_index: 149, cdna_pos: 300, fraction: 0.34, hgvs_c: "c.250G>T", hgvs_p: "p.(Gly84Cys)", effect: "MISSENSE", label: "Donor edit" };
  const withEdits = (edits: unknown[]) => ({ ...hdrSample, biology: { ...(hdrSample as any).biology, edits } }) as RecordSample;

  it("lists known variants with their clinical significance", () => {
    wrap(<ConsequenceList sample={withEdits([{ ...edit, known_variants: [{ id: "rs121912345", source: "dbSNP", start: 1, end: 1, alleles: ["G", "T"], clinical_significance: ["pathogenic"] }] }])} />);
    expect(screen.getByRole("link", { name: "rs121912345" })).toHaveAttribute("href", "https://www.ncbi.nlm.nih.gov/snp/rs121912345");
    expect(screen.getByText(/pathogenic/)).toBeInTheDocument();
  });

  it("does not link a variant from another species' source to human dbSNP", () => {
    wrap(<ConsequenceList sample={withEdits([{ ...edit, known_variants: [{ id: "rs27059461", source: "Mouse Genomes Project", start: 1, end: 1, alleles: ["A", "G"], clinical_significance: [] }] }])} />);
    expect(screen.queryByRole("link", { name: "rs27059461" })).not.toBeInTheDocument();
    expect(screen.getByText("rs27059461")).toBeInTheDocument();
    expect(screen.getByText(/Mouse Genomes Project/)).toBeInTheDocument();
  });

  it("shows None when the lookup found nothing and hides the column without a lookup", () => {
    const { unmount } = wrap(<ConsequenceList sample={withEdits([{ ...edit, known_variants: [] }])} />);
    expect(screen.getByText("None")).toBeInTheDocument();
    unmount();
    wrap(<ConsequenceList sample={withEdits([edit])} />);
    expect(screen.queryByText("Known variants")).not.toBeInTheDocument();
  });

  const atCut = (cut_location: string, cut_region: unknown) =>
    ({ ...koSample, biology: { cut_site_cdna: null, cut_location, cut_region, knockout: null, edits: [], notes: [] } }) as unknown as RecordSample;
  const promoter = { kind: "PROMOTER", chromosome: "19", position: 852243, distance_to_transcript: 60 };

  it("names a promoter cut by its distance from the start site, not as intronic", () => {
    wrap(<ConsequenceList sample={atCut("PROMOTER", { ...promoter, regulatory_features: null })} />);
    expect(screen.getByText("Promoter region, 60 bp upstream of the start site")).toBeInTheDocument();
    expect(screen.getByText("chr19:852,243")).toBeInTheDocument();
    expect(screen.queryByText("Intronic")).not.toBeInTheDocument();
    expect(screen.queryByText("Regulatory element")).not.toBeInTheDocument();
  });

  it("lists the regulatory elements Ensembl annotates, or says there are none", () => {
    const { unmount } = wrap(
      <ConsequenceList sample={atCut("PROMOTER", { ...promoter, regulatory_features: [{ id: "ENSR19_57FZC", type: "CTCF_binding_site", start: 1, end: 2 }] })} />
    );
    expect(screen.getByText(/CTCF binding site/)).toBeInTheDocument();
    expect(screen.getByText("ENSR19_57FZC")).toBeInTheDocument();
    unmount();
    wrap(<ConsequenceList sample={atCut("PROMOTER", { ...promoter, regulatory_features: [] })} />);
    expect(screen.getByText("None annotated by Ensembl")).toBeInTheDocument();
  });

  it("still reads a record made before regions were told apart", () => {
    wrap(<ConsequenceList sample={atCut("INTRONIC", undefined)} />);
    expect(screen.getByText("Intronic")).toBeInTheDocument();
  });
});

describe("StructureViewer", () => {
  afterEach(() => vi.unstubAllGlobals());
  const predicted = {
    source: "AlphaFold", id: "AF-P08246-F1", model_url: "https://alphafold.ebi.ac.uk/files/AF-P08246-F1-model_v6.cif",
    mean_plddt: 77.44, cut_residue: 60, cut_residue_plddt: 93.2, cut_residue_band: "VERY_HIGH", ptc_residue: 72,
  };

  it("shows model confidence at the cut residue", async () => {
    mockFetch({ "/api/analyses/": { uniprot: "P08246", structures: [], predicted } });
    wrap(<StructureViewer record={koRecord} sample={koSample} />);
    expect(await screen.findByText(/cut residue 60: pLDDT 93 \(very high\) · early stop at residue 72/)).toBeInTheDocument();
  });

  const assessed = { ...koSample, biology: { ...koSample.biology!, knockout: { gated: false } } } as RecordSample;

  it("shows the top allele's ESMFold model beside the wild type", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:allele"), revokeObjectURL: vi.fn() }));
    mockFetch({
      "/api/analyses/mug12rka-9c156a/structures/allele": {
        allele: "-1", frequency: 0.45, residues: 71, cut_residue: 60, ptc_residue: 72, message: null,
        model: { id: "ESMFold-71aa", source: "ESMFold", pdb_data: "ATOM", mean_plddt: 81.25 },
      },
      "/api/analyses/": { uniprot: "P08246", structures: [], predicted },
    });
    wrap(<StructureViewer record={koRecord} sample={assessed} />);
    expect(await screen.findByText(/71 residues · mean pLDDT 81.3 · stops at residue 72/)).toBeInTheDocument();
    expect(screen.getByText(/Top allele -1/)).toBeInTheDocument();
    expect(screen.getByText(/45.0% of reads/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Top allele protein structure" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Wild-type protein structure" })).toBeInTheDocument();
  });

  it("explains why the top allele was not folded", async () => {
    mockFetch({
      "/api/analyses/mug12rka-9c156a/structures/allele": {
        allele: "-3", frequency: 0.3, residues: 420, cut_residue: 60, ptc_residue: null, model: null,
        message: "ESMFold accepts up to 400 residues; got 420",
      },
      "/api/analyses/": { uniprot: "P08246", structures: [], predicted },
    });
    wrap(<StructureViewer record={koRecord} sample={assessed} />);
    expect(await screen.findByText("ESMFold accepts up to 400 residues; got 420")).toBeInTheDocument();
  });

  it("shows the rule engine's structure notes, warnings first", async () => {
    const notes = [
      { level: "info", code: "FOLDED_CORE_LOST", message: "The -1 allele stops at residue 153, before 60% of the confidently folded residues" },
      { level: "warning", code: "CUT_IN_DISORDER", message: "The cut lands where the model predicts disorder" },
    ];
    mockFetch({ "/api/analyses/": { uniprot: "P08246", structures: [], predicted: { ...predicted, rule_notes: notes } } });
    wrap(<StructureViewer record={koRecord} sample={koSample} />);
    const box = await screen.findByTestId("structure-notes");
    expect([...box.querySelectorAll("p")].map((p) => p.className)).toEqual(["tp-notice", "tp-notice tp-notice--info"]);
    expect(box).toHaveTextContent("predicts disorder");
  });

  it("says when there is no model or no accession", async () => {
    mockFetch({ "/api/analyses/": { uniprot: "P08246", structures: [], predicted: null } });
    const { unmount } = wrap(<StructureViewer record={koRecord} sample={koSample} />);
    expect(await screen.findByText("No AlphaFold model for P08246")).toBeInTheDocument();
    unmount();
    wrap(<StructureViewer record={{ ...koRecord, target: null }} sample={koSample} />);
    expect(screen.getByText("No UniProt accession for this target")).toBeInTheDocument();
  });
});
