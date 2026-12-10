import type { AnalysisRecord, EditingMode, SampleSource } from "../../api/types";
import { HUMAN } from "../../lib/species";

/** Everything the New analysis form can be filled with in one go: from an earlier analysis or from an example. */
export interface FormPreset {
  mode: EditingMode;
  reference: File | null;
  reverseReference: File | null;
  samples: File[];
  source: SampleSource | null;
  guide: string;
  guide2: string;
  baseEditor: { type: "CBE" | "ABE"; window_start: number; window_end: number } | null;
  donor: string;
  pegrna: string;
  species: string;
  target: string;
  uniprot: string;
  cellLine: string;
  locusCopies: string;
  name: string;
}

/** The files and settings of an earlier analysis, to run it again. */
export function presetFromAnalysis(record: AnalysisRecord, files: { role: string; file: File }[]): FormPreset {
  const s = record.settings;
  return {
    mode: record.mode,
    reference: files.find((f) => f.role === "reference")?.file ?? null,
    reverseReference: files.find((f) => f.role === "reference_reverse")?.file ?? null,
    samples: files.filter((f) => f.role === "sample").map((f) => f.file),
    source: s.sample_source,
    guide: s.guide,
    guide2: s.guide2 ?? "",
    baseEditor: s.base_editor ? { type: s.base_editor.type, window_start: s.base_editor.window_start, window_end: s.base_editor.window_end } : null,
    donor: s.donor_sequence ?? "",
    pegrna: s.pegrna_extension ?? "",
    species: record.target?.species ?? HUMAN.id,
    target: record.target?.query ?? "",
    uniprot: s.uniprot ?? "",
    cellLine: s.cell_line ?? "",
    locusCopies: s.locus_copies ? String(s.locus_copies) : "",
    name: record.name,
  };
}
