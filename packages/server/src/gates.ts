/**
 * The rule engine's plate- and design-level gates around the per-sample QC decision.
 */

import {
  AdaptiveDspController,
  CohortAnomalyGate,
  PreFlightGate,
  StructureEvidenceGate,
  type Issue,
  type StructureEvidence,
  type TraceMetricState,
} from "@tracepulse/rules";
import type { BiologicalAssessmentReport } from "@tracepulse/annotation";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { ServerConfig } from "./config.js";
import type { AnalysisCore, AnalysisSettings, EditingMode, GuideHit, HdrDesign, RecordSample, SampleSource } from "./contract.js";
import { runEngine } from "./python.js";

export interface DesignContext {
  mode: EditingMode;
  guide_hit: GuideHit;
  pam: string;
  reference: string;               // reference read base calls
  hdr_design: HdrDesign | null;    // HDR donor edit, or the pegRNA edit in PRIME_EDITING
  base_editor: AnalysisSettings["base_editor"];
}

/** Design problems the rule engine can see from the guide hit and the intended edit (7.1). */
export function designChecks(d: DesignContext): Issue[] {
  const hit = d.guide_hit;
  return new PreFlightGate().validateDesign({
    mode: d.mode,
    guide: hit.guide,
    pam: d.pam,
    guide_strand: hit.strand,
    protospacer_start: hit.protospacer_start,
    protospacer_end: hit.protospacer_end,
    cut_index: hit.cut_index,
    reference: d.reference,
    edited_sequence: d.hdr_design?.hdr_sequence ?? null,
    intended_edits: d.hdr_design?.intended_edits ?? [],
    base_editor: d.base_editor,
  });
}

interface EngineSample {
  sample_id: string;
  path: string;
  file_name: string;
}

/**
 * Re-runs poorly fitted reads with the settings the rule engine's adaptive controller suggests (7.2) and
 * keeps the retry only where the fit improves. Paired forward/reverse samples are not retried.
 */
export async function retryPoorFits(
  core: AnalysisCore,
  request: { samples: EngineSample[] } & Record<string, unknown>,
  dir: string,
  config: Pick<ServerConfig, "python" | "engineDir">,
  onWait?: (waiting: boolean) => void
): Promise<void> {
  const controller = new AdaptiveDspController();
  const retries = core.samples.flatMap((s) => {
    if (s.error || !s.metric_state || s.paired_read) return [];
    const tuned = controller.tune(s.metric_state as TraceMetricState);
    const input = request.samples.find((x) => x.sample_id === s.sample_id);
    return tuned && input ? [{ sample: s, input, tuned }] : [];
  });
  if (retries.length === 0) return;

  const retryDir = path.join(dir, "retry");
  await fs.mkdir(retryDir, { recursive: true });
  const retryRequest = {
    ...request,
    samples: retries.map(({ input, tuned }) => ({
      ...input,
      shift_range: tuned.settings.shift_range,
      window_length: tuned.settings.window_length,
    })),
  };
  const requestPath = path.join(retryDir, "request.json");
  await fs.writeFile(requestPath, JSON.stringify(retryRequest));
  await runEngine(config, ["analyze", "--request", requestPath, "--out-dir", retryDir], onWait);
  const retried: AnalysisCore = JSON.parse(await fs.readFile(path.join(retryDir, "core.json"), "utf-8"));

  for (const { sample, tuned } of retries) {
    const before = sample.metric_state!.deconvolution_r_squared ?? 0;
    const again = retried.samples.find((s) => s.sample_id === sample.sample_id);
    const after = again?.metric_state?.deconvolution_r_squared ?? null;
    const improved = Boolean(again && !again.error && again.trace_file && after !== null && after > before);
    const record = { ...tuned.settings, reason: tuned.reason, r_squared_before: before, r_squared_after: after, improved };
    const i = core.samples.indexOf(sample);
    if (improved && again) {
      const traceFile = `traces/${sample.sample_id}_retry.json`;
      await fs.copyFile(path.join(retryDir, again.trace_file!), path.join(dir, traceFile));
      core.samples[i] = { ...again, trace_file: traceFile, dsp_retry: record };
    } else {
      core.samples[i] = { ...sample, dsp_retry: record };
    }
  }
}

/** Plate-level anomalies across all samples of an analysis (7.3). */
export function cohortChecks(samples: RecordSample[], mode: EditingMode, sampleSource: SampleSource): Issue[] {
  return new CohortAnomalyGate().validateBatch(
    samples.map((s) => ({
      sample_id: s.sample_id,
      file_name: s.file_name,
      metric_state: s.metric_state as TraceMetricState | null,
      qc: s.qc,
      error: Boolean(s.error),
    })),
    mode,
    sampleSource
  );
}

/** The rule engine's reading of the wild-type model's confidence against the knockout alleles (7.6). */
export function structureEvidence(report: BiologicalAssessmentReport, plddt: number[]): StructureEvidence {
  return new StructureEvidenceGate().assess(
    plddt,
    report.alleles.map((a) => ({
      shift: a.shift,
      label: a.shift_str,
      frequency: a.efficiency,
      frameshift: a.is_frameshift,
      cut_residue: a.cut_residue_index,
      ptc_residue: a.ptc_residue_index,
      nmd_status: a.nmd_status,
    }))
  );
}
