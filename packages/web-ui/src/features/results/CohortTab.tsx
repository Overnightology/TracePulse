import type { AnalysisRecord, EditingMode, RecordSample } from "../../api/types";
import { Badge } from "../../design/components/Badge";
import { Button } from "../../design/components/Button";
import { Card } from "../../design/components/Card";
import { Stat } from "../../design/components/Stat";
import { GENOTYPE_LABEL, pct, QC_LABEL, QC_TONE, shiftLabel, unedited } from "../../lib/format";
import { csvCell, download } from "../../lib/export";

interface CohortTabProps {
  record: AnalysisRecord;
  onSelectSample: (sampleId: string) => void;
}

/** The mode's headline number for one sample: target conversion, the templated edit, or any edit. */
function primaryValue(mode: EditingMode, s: RecordSample): number {
  if (mode === "BASE_EDITING" && s.base_editing) return s.base_editing.target_conversion;
  if ((mode === "HDR" || mode === "PRIME_EDITING") && s.hdr) return s.hdr.hdr_fraction;
  return 1 - unedited(s.indel_distribution);
}

/** A sample that ran and whose trace could be read. */
const readable = (s: RecordSample) => !s.error && s.qc?.qc_status !== "FAIL_UNREADABLE";

export function CohortTab({ record, onSelectSample }: CohortTabProps) {
  const samples = record.samples;
  const passed = samples.filter((s) => s.qc?.qc_status === "PASS").length;
  const failed = samples.filter((s) => !readable(s)).length;
  const marginal = samples.filter((s) => s.qc?.qc_status === "WARN_MARGINAL_QUALITY").length;

  const metric = record.mode === "BASE_EDITING" ? "conversion" : record.mode === "HDR" || record.mode === "PRIME_EDITING" ? "templated" : "editing";

  const exportCohortCsv = () => {
    const headers = ["sample_id", "file_name", "qc_status", "genotype", "confidence", metric, "knockout_score", "top_allele", "top_allele_frequency", "error"];
    const rows = samples.map((s) => {
      const top = s.alleles.find((a) => a.category === "INDEL");
      const round = (v: number) => Number(v.toFixed(4));
      return [
        s.sample_id,
        s.file_name,
        s.qc?.qc_status ?? "",
        s.qc?.genotype_classification ? GENOTYPE_LABEL[s.qc.genotype_classification] : "",
        s.qc?.confidence_score != null ? round(s.qc.confidence_score) : "",
        s.error ? "" : round(primaryValue(record.mode, s)),
        s.error || s.knockout_score === null ? "" : round(s.knockout_score),
        top?.label ?? "",
        top ? round(top.frequency) : "",
        s.error?.message ?? "",
      ]
        .map(csvCell)
        .join(",");
    });
    download(`${record.id}_cohort_summary.csv`, [headers.join(","), ...rows].join("\n"), "text/csv");
  };

  return (
    <div className="tp-stack-y">
      <div className="tp-stats">
        <Stat label="Total samples" value={String(samples.length)} help="sampleSource" />
        <Stat label="Passed QC" value={String(passed)} tone="ok" help="qc" detail={`${pct(passed / Math.max(1, samples.length))} of cohort`} />
        {marginal > 0 && <Stat label="Marginal QC" value={String(marginal)} tone="warn" help="qc" />}
        {failed > 0 && <Stat label="Failed or unreadable" value={String(failed)} tone="bad" help="qc" />}
      </div>

      <Card title={`Cohort samples (${samples.length})`} help="sampleSource">
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "var(--s3)" }}>
          <Button size="sm" onClick={exportCohortCsv}>
            Export cohort CSV
          </Button>
        </div>
        <table className="tp-table">
          <thead>
            <tr>
              <th>Sample file</th>
              <th>QC</th>
              <th className="num">
                {metric[0].toUpperCase() + metric.slice(1)}
              </th>
              {record.mode === "KNOCKOUT" && <th className="num">KO Score</th>}
              <th>Genotype</th>
              <th>Top allele</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {samples.map((s) => {
              const top = s.alleles.find((a) => a.category === "INDEL");
              const qcStatus = s.qc?.qc_status;
              const tone = qcStatus ? QC_TONE[qcStatus] : "bad";
              const label = qcStatus ? QC_LABEL[qcStatus] : s.error ? "Failed" : "–";

              const primaryMetric = s.error ? "–" : pct(primaryValue(record.mode, s));

              return (
                <tr key={s.sample_id} style={{ cursor: "pointer" }} onClick={() => onSelectSample(s.sample_id)}>
                  <td>
                    <strong>{s.file_name}</strong>
                    {s.error && <p className="tp-error" style={{ margin: 0, fontSize: "var(--fs-2xs)" }}>{s.error.message}</p>}
                  </td>
                  <td>
                    <Badge tone={tone}>{label}</Badge>
                  </td>
                  <td className="num mono">{primaryMetric}</td>
                  {record.mode === "KNOCKOUT" && (
                    <td className="num mono">{s.error ? "–" : pct(s.knockout_score)}</td>
                  )}
                  <td>{s.qc?.genotype_classification ? GENOTYPE_LABEL[s.qc.genotype_classification] : "–"}</td>
                  <td>{top ? `${shiftLabel(top.label)} (${pct(top.frequency)})` : "–"}</td>
                  <td style={{ textAlign: "right" }}>
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectSample(s.sample_id);
                      }}
                    >
                      Inspect
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
