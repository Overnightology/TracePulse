export type * from "../../../server/src/contract";

import type { RecordSample } from "../../../server/src/contract";

type Qc = NonNullable<RecordSample["qc"]>;
export type QcStatus = Qc["qc_status"];
export type GenotypeClassification = Qc["genotype_classification"];
export type QcMetricCheck = Qc["metric_checks"][number];

export interface LlmPreset {
  id: string;
  label: string;
  provider: "anthropic" | "openai_compatible";
  base_url: string | null;
  example_model: string;
  note: string;
}

export interface LlmSettingsView {
  provider: "anthropic" | "openai_compatible";
  base_url: string | null;
  model: string | null;
  api_key_set: boolean;
  from_environment: boolean;
  updated_at: string | null;
  presets: LlmPreset[];
}
