import type { EditingMode, GenotypeClassification, QcStatus, SampleSource } from "../api/types";

export const pct = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || Number.isNaN(x) ? "–" : `${(x * 100).toFixed(digits)}%`;

export const MODE_LABEL: Record<EditingMode, string> = { KNOCKOUT: "Knockout", BASE_EDITING: "Base editing", HDR: "HDR", PRIME_EDITING: "Prime editing" };
/** Name of the templated edit in HDR and prime editing analyses. */
export const templatedLabel = (mode: EditingMode): string => (mode === "PRIME_EDITING" ? "Prime edit" : "HDR");
export const QC_LABEL: Record<QcStatus, string> = { PASS: "Pass", WARN_MARGINAL_QUALITY: "Marginal", FAIL_UNREADABLE: "Fail" };
export const QC_TONE: Record<QcStatus, "ok" | "warn" | "bad"> = { PASS: "ok", WARN_MARGINAL_QUALITY: "warn", FAIL_UNREADABLE: "bad" };
export const SOURCE_LABEL: Record<SampleSource, string> = { CLONE: "Single-cell clone", POOL: "Pool of edited cells" };
export const GENOTYPE_LABEL: Record<GenotypeClassification, string> = {
  BIALLELIC_FRAME_SHIFT_KO: "Biallelic frameshift",
  HETEROZYGOUS_KO_WT: "Heterozygous knockout",
  IN_FRAME_EDIT_ONLY: "In-frame only",
  UNEDITED_WILD_TYPE: "Unedited",
  POLYCLONAL_MOSAIC: "Mixed population",
  BASE_EDITED_HOMOZYGOUS: "Edited, both alleles",
  BASE_EDITED_HETEROZYGOUS: "Edited, one allele",
  HDR_HOMOZYGOUS: "HDR, both alleles",
  HDR_HETEROZYGOUS: "HDR, one allele",
  HDR_WITH_INDEL: "HDR plus indel",
  PRIME_EDITED_HOMOZYGOUS: "Prime edit, both alleles",
  PRIME_EDITED_HETEROZYGOUS: "Prime edit, one allele",
  PRIME_EDITED_WITH_INDEL: "Prime edit plus indel",
  NON_CODING_EDIT_ALL_COPIES: "Non-coding edit, every copy",
  NON_CODING_EDIT_WITH_WT: "Non-coding edit, one copy",
  EDITED_POOL: "Edited pool",
  NOT_CALLED: "Not called",
};

export function shiftLabel(label: string): string {
  if (label === "WT") return "Unedited";
  if (label === "PE") return "Prime edit";
  if (/^-\d+$/.test(label)) return `−${label.slice(1)} del`;
  if (/^\+\d+$/.test(label)) return `${label} ins`;
  return label;
}

export const formatDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export const unedited = (distribution: Record<string, number>): number => distribution["0"] ?? 0;

export function ntClass(base: string): "a" | "c" | "g" | "t" | "n" {
  const b = base.toLowerCase();
  return b === "a" || b === "c" || b === "g" || b === "t" ? b : "n";
}
