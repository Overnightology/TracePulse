import type { AnalysisRecord, RecordSample } from "../api/types";
import { GENOTYPE_LABEL, MODE_LABEL, pct, QC_LABEL, shiftLabel, templatedLabel } from "./format";

export const csvCell = (v: string | number): string => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

export function allelesToCsv(sample: RecordSample): string {
  const header = ["label", "category", "frequency", "n_deleted", "n_inserted", "n_mutated", "aligned_sequence", "reference_sequence"];
  const rows = sample.alleles.map((a) =>
    [a.label, a.category, a.frequency, a.n_deleted, a.n_inserted, a.n_mutated, a.aligned_sequence, a.reference_sequence].map(csvCell).join(",")
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

export function buildMarkdown(record: AnalysisRecord, sample: RecordSample): string {
  const ko = sample.biology?.knockout;
  if (ko && !ko.gated) return ko.markdown_report;
  const hit = record.core.guide_hit;
  const lines = [
    `# ${record.name} · ${sample.file_name}`,
    "",
    `- Editing type: ${MODE_LABEL[record.mode]}`,
    `- Guide: ${hit.guide} (${hit.strand} strand, cut after base ${hit.cut_index})`,
  ];
  if (sample.qc) {
    lines.push(`- QC: ${QC_LABEL[sample.qc.qc_status]}`);
    lines.push(`- Genotype: ${GENOTYPE_LABEL[sample.qc.genotype_classification]}`);
  }
  lines.push("", "## Outcome", "");
  if (record.mode === "BASE_EDITING" && sample.base_editing) {
    lines.push(`- Target conversion: ${pct(sample.base_editing.target_conversion)}`, `- Bystander max: ${pct(sample.base_editing.bystander_max)}`);
  } else if ((record.mode === "HDR" || record.mode === "PRIME_EDITING") && sample.hdr) {
    lines.push(`- ${templatedLabel(record.mode)}: ${pct(sample.hdr.hdr_fraction)}`, `- Indels: ${pct(sample.hdr.indel_fraction)}`, `- Unedited: ${pct(sample.hdr.wt_fraction)}`);
  } else {
    if (sample.excision_fraction !== null && sample.excision_fraction !== undefined) lines.push(`- Excision: ${pct(sample.excision_fraction)}`);
    lines.push(`- Knockout score: ${pct(sample.knockout_score)}`);
  }
  lines.push("", "## Alleles", "", "| Allele | Frequency |", "|:--|--:|");
  for (const a of sample.alleles) lines.push(`| ${shiftLabel(a.label)} | ${pct(a.frequency)} |`);
  for (const e of sample.biology?.edits ?? []) lines.push(`- ${e.label}: ${e.hgvs_c ?? e.location} ${e.hgvs_p ?? ""}`.trimEnd());
  return lines.join("\n") + "\n";
}

export function download(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
