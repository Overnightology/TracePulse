import type { AnalysisRecord, RecordSample } from "../../api/types";
import type { HelpKey } from "../../copy/help";
import { Stat } from "../../design/components/Stat";
import { GENOTYPE_LABEL, pct, QC_LABEL, QC_TONE, shiftLabel, templatedLabel, unedited } from "../../lib/format";

export interface StatSpec {
  label: string;
  help: HelpKey;
  value: string;
  detail?: string;
  tone?: "ok" | "warn" | "bad";
}

/**
 * A clone's genotype call, first in the strip: for a clone it is the answer. A pool has no
 * genotype, and a read that failed QC gets none worth showing.
 */
function genotypeStat(record: AnalysisRecord, sample: RecordSample): StatSpec | null {
  const call = sample.qc?.genotype_classification;
  if (!call || record.settings.sample_source === "POOL" || call === "EDITED_POOL" || call === "NOT_CALLED") return null;
  if (sample.qc?.qc_status === "FAIL_UNREADABLE") return null;
  return { label: "Genotype", help: "genotype", value: GENOTYPE_LABEL[call], detail: `Confidence ${pct(sample.qc!.confidence_score)}` };
}

export function summaryStats(record: AnalysisRecord, sample: RecordSample): StatSpec[] {
  const genotype = genotypeStat(record, sample);
  // A failed read keeps the strip's shape, but only its QC verdict is a result
  const failed = sample.qc?.qc_status === "FAIL_UNREADABLE";
  const stats = modeStats(record, sample).map((s) => (failed && s.label !== "QC" ? { ...s, value: "–", detail: undefined } : s));
  return genotype ? [genotype, ...stats] : stats;
}

function modeStats(record: AnalysisRecord, sample: RecordSample): StatSpec[] {
  const qc: StatSpec = sample.qc
    ? { label: "QC", help: "qc", value: QC_LABEL[sample.qc.qc_status], tone: QC_TONE[sample.qc.qc_status] }
    : { label: "QC", help: "qc", value: "–" };
  const editedShare = 1 - unedited(sample.indel_distribution);
  if (record.mode === "BASE_EDITING" && sample.base_editing) {
    const be = sample.base_editing;
    return [
      { label: "Target conversion", help: "targetConversion", value: pct(be.target_conversion), detail: `${be.editor} · window ${be.window_start}–${be.window_end}` },
      { label: "Bystander max", help: "bystander", value: pct(be.bystander_max) },
      { label: "Indels", help: "indels", value: pct(editedShare) },
      qc,
    ];
  }
  if ((record.mode === "HDR" || record.mode === "PRIME_EDITING") && sample.hdr) {
    const pe = record.mode === "PRIME_EDITING";
    return [
      { label: templatedLabel(record.mode), help: pe ? "primeEditFraction" : "hdrFraction", value: pct(sample.hdr.hdr_fraction) },
      { label: "Indels", help: "indels", value: pct(sample.hdr.indel_fraction) },
      { label: "Unedited", help: "unedited", value: pct(sample.hdr.wt_fraction) },
      qc,
    ];
  }
  if (sample.excision_fraction !== null && sample.excision_fraction !== undefined) {
    return [
      { label: "Excision", help: "excision", value: pct(sample.excision_fraction) },
      { label: "Editing", help: "editing", value: pct(editedShare) },
      { label: "Knockout score", help: "knockoutScore", value: pct(sample.knockout_score) },
      qc,
    ];
  }
  const top = sample.alleles.find((a) => a.category === "INDEL");
  return [
    { label: "Editing", help: "editing", value: pct(editedShare), detail: sample.paired_read ? "Forward + reverse" : undefined },
    { label: "Knockout score", help: "knockoutScore", value: pct(sample.knockout_score) },
    { label: "Top allele", help: "topAllele", value: top ? shiftLabel(top.label) : "–", detail: top ? pct(top.frequency) : undefined },
    qc,
  ];
}

export function SummaryStrip({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  return (
    <div className="tp-stats" data-count={summaryStats(record, sample).length}>
      {summaryStats(record, sample).map((s) => (
        <Stat key={s.label} {...s} />
      ))}
    </div>
  );
}
