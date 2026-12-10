import type { EditingMode, JobStage, SampleSource } from "../../api/types";

export interface RunPlan {
  mode: EditingMode;
  samples: number;
  source: SampleSource;
  guide2: boolean;
  reverse: boolean;
  target: string;
  cellLine: string;
}

/** The stages in the order the server goes through them; waiting for an engine comes before any work. */
const STAGE_ORDER: JobStage[] = ["queued", "engine", "refit", "target", "cell_line", "samples", "checks", "saving"];

/**
 * What the server does for this run, in the order it does it, each step with the stage the
 * server reports while doing it. Steps that do not apply are left out.
 */
function plan(p: RunPlan): { text: string; stage: JobStage }[] {
  const reads = `${p.samples} edited trace${p.samples === 1 ? "" : "s"}`;
  const fit: Record<EditingMode, string> = {
    KNOCKOUT: "Decomposing each trace into indel alleles",
    BASE_EDITING: "Measuring base conversion across the protospacer",
    HDR: "Aligning the donor and counting HDR alleles",
    PRIME_EDITING: "Placing the pegRNA edit and counting its alleles",
  };
  const target = p.target.trim();
  const cellLine = p.cellLine.trim();
  const step = (stage: JobStage, ...texts: string[]) => texts.map((text) => ({ text, stage }));
  return [
    ...step(
      "engine",
      `Reading the reference and ${reads}`,
      "Finding the guide and the cut on the reference",
      "Aligning each read to the reference",
      "Measuring read quality: Phred, signal to noise, spacing",
      fit[p.mode],
      ...(p.guide2 ? ["Modelling the excision between the two cuts"] : []),
      ...(p.reverse ? ["Fitting forward and reverse reads together"] : [])
    ),
    ...step("refit", "Checking each fit and re-running the poor ones"),
    ...(target ? step("target", `Resolving ${target} in Ensembl and UniProt`, "Placing the cut on the transcript") : []),
    ...(cellLine ? step("cell_line", `Looking up ${cellLine} in Cellosaurus and DepMap`) : []),
    ...step(
      "samples",
      p.source === "POOL" ? "Quality gate and outcome shares of each pool" : "Quality gate and genotype of each clone",
      ...(target ? ["Translating alleles: reading frame, stop codons, NMD", "Checking protein domains and known variants"] : [])
    ),
    ...step("checks", ...(target ? ["Checking which transcripts the cut reaches"] : []), "Checks across all samples"),
    ...step("saving", "Saving the analysis"),
  ];
}

/** The steps of this run as the lines the animation lists. */
export function runSteps(p: RunPlan): string[] {
  return plan(p).map((s) => s.text);
}

/**
 * The last step that can be under way while the server is in `stage`: the animation's clock
 * may reach it but not pass it. Before the server has said anything, that is the first step.
 */
export function stepCeiling(p: RunPlan, stage: JobStage | null): number {
  if (stage === null) return 0;
  const reached = STAGE_ORDER.indexOf(stage);
  let ceiling = 0;
  plan(p).forEach((s, i) => {
    if (STAGE_ORDER.indexOf(s.stage) <= reached) ceiling = i;
  });
  return ceiling;
}
