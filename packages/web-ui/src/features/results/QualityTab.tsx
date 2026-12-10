import type { QcMetricCheck, RecordSample, TraceMetricStateV2 } from "../../api/types";
import type { HelpKey } from "../../copy/help";
import { Badge } from "../../design/components/Badge";
import { Card } from "../../design/components/Card";
import { HelpTip } from "../../design/components/HelpTip";
import { IssueNotices } from "./IssueNotices";
import { RescuePrimers } from "./RescuePrimers";
import { GENOTYPE_LABEL, pct, QC_LABEL, QC_TONE } from "../../lib/format";

const METRICS: { key: QcMetricCheck["key"] & keyof TraceMetricStateV2; label: string; help: HelpKey; fmt: (v: number) => string; target: string }[] = [
  { key: "mean_phred_score", label: "Mean Phred", help: "phred", fmt: (v) => v.toFixed(1), target: "≥ 30" },
  { key: "min_phred_in_window", label: "Lowest window", help: "phredWindow", fmt: (v) => v.toFixed(1), target: "≥ 20" },
  { key: "signal_to_noise_ratio", label: "Signal to noise", help: "snr", fmt: (v) => v.toFixed(1), target: "≥ 20" },
  { key: "peak_spacing_stdev", label: "Peak spacing SD", help: "spacing", fmt: (v) => v.toFixed(2), target: "≤ 3.0" },
  { key: "uncalled_secondary_peaks_ratio", label: "Secondary peaks", help: "secondary", fmt: (v) => pct(v), target: "< 25%" },
  { key: "deconvolution_r_squared", label: "Model fit R²", help: "r2", fmt: (v) => v.toFixed(3), target: "≥ 0.70" },
];

const CHECK_LABEL: Record<QcMetricCheck["status"], { text: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  pass: { text: "Pass", tone: "ok" },
  warn: { text: "Marginal", tone: "warn" },
  fail: { text: "Fail", tone: "bad" },
  not_applicable: { text: "Not used", tone: "neutral" },
};

/** The rule engine's thresholds for a metric, e.g. "≥ 30 · fail < 20". */
function thresholds(c: QcMetricCheck, fmt: (v: number) => string): string {
  const [ok, bad] = c.direction === "min" ? ["≥", "<"] : c.key === "uncalled_secondary_peaks_ratio" ? ["<", "≥"] : ["≤", ">"];
  return `${ok} ${fmt(c.warn)}${c.fail !== null ? ` · fail ${bad} ${fmt(c.fail)}` : ""}`;
}

export function QualityTab({ recordId, sample }: { recordId: string; sample: RecordSample }) {
  if (!sample.qc || !sample.metric_state) return <p className="tp-muted">No quality data</p>;
  return (
    <div className="tp-stack-y">
      <QcDetails sample={sample} />
      <Card title="Rescue primers" help="rescuePrimers">
        <RescuePrimers recordId={recordId} sample={sample} />
      </Card>
    </div>
  );
}

/** The verdict, every metric with its thresholds, paired reads and the reasons: the Quality tab and the report. */
export function QcDetails({ sample }: { sample: RecordSample }) {
  const qc = sample.qc;
  const m = sample.metric_state;
  if (!qc || !m) return <p className="tp-muted">No quality data</p>;
  // Records analysed before the rule engine reported its checks fall back to the fixed targets
  const checks = qc.metric_checks ?? null;
  const qcReason = qc.reasons.find((r) => r.startsWith("[qc_status]"))?.replace(/^\[qc_status\]\s*/, "") ?? null;
  const exception = qc.qc_status === "PASS" && checks?.some((c) => c.status === "warn") ? qcReason : null;
  return (
    <>
      <Card title="Verdict" help="qc">
        <dl className="tp-dl">
          <dt>Read quality</dt>
          <dd><Badge tone={QC_TONE[qc.qc_status]}>{QC_LABEL[qc.qc_status]}</Badge></dd>
          <dt>Genotype</dt>
          <dd>{GENOTYPE_LABEL[qc.genotype_classification]}</dd>
          <dt>Confidence<HelpTip topic="confidence" /></dt>
          <dd className="num">{pct(qc.confidence_score)}</dd>
        </dl>
      </Card>
      <Card title="Metrics" help="metricChecks">
        <table className="tp-table tp-table--compact">
          <thead>
            <tr>
              <th>Metric</th>
              <th className="num">Value</th>
              <th className="num">Threshold</th>
              {checks && <th>Status</th>}
            </tr>
          </thead>
          <tbody>
            {METRICS.map((row) => {
              const v = m[row.key] as number | null;
              const c = checks?.find((x) => x.key === row.key);
              return (
                <tr key={row.key}>
                  <td>{row.label}<HelpTip topic={row.help} /></td>
                  <td className="num">{v === null ? "–" : row.fmt(v)}</td>
                  <td className="num tp-muted">{c ? thresholds(c, row.fmt) : row.target}</td>
                  {checks && <td>{c && <Badge tone={CHECK_LABEL[c.status].tone}>{CHECK_LABEL[c.status].text}</Badge>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {exception && <p className="tp-note">Passed despite a marginal metric: {exception}</p>}
        {sample.alignment && (
          <p className="tp-note">QC measured on bases {sample.alignment.qc_region_start + 1}–{sample.alignment.qc_region_end}</p>
        )}
        {sample.dsp_retry && (
          <p className="tp-note">
            {sample.dsp_retry.improved ? "Fit re-run" : "Re-run did not improve the fit"}: indel range {sample.dsp_retry.shift_range[0]} to +
            {sample.dsp_retry.shift_range[1]}, {sample.dsp_retry.window_length}-base window (R² {sample.dsp_retry.r_squared_before.toFixed(2)}
            {sample.dsp_retry.r_squared_after !== null && ` → ${sample.dsp_retry.r_squared_after.toFixed(2)}`})
            <HelpTip topic="dspRetry" />
          </p>
        )}
      </Card>
      {sample.paired_concordance && (
        <Card title="Paired reads" help="pairedReads">
          <table className="tp-table tp-table--compact">
            <thead>
              <tr>
                <th>Read</th>
                <th className="num">Model fit R²</th>
                <th className="num">Edited</th>
                <th className="num">Frameshift</th>
              </tr>
            </thead>
            <tbody>
              {([["Forward", sample.file_name, sample.paired_concordance.forward], ["Reverse", sample.paired_read?.file_name, sample.paired_concordance.reverse]] as const).map(
                ([label, file, fit]) => (
                  <tr key={label}>
                    <td>{label} <span className="tp-muted mono">{file}</span></td>
                    <td className="num">{fit.r_squared === null ? "–" : fit.r_squared.toFixed(3)}</td>
                    <td className="num">{pct(fit.edited)}</td>
                    <td className="num">{pct(fit.frameshift)}</td>
                  </tr>
                )
              )}
            </tbody>
          </table>
          <div className="tp-design-checks">
            <IssueNotices issues={sample.paired_concordance.issues} />
          </div>
        </Card>
      )}
      <Card title="Reasons">
        <ul className="tp-list">
          {/* The rule engine's clone action is kept in the data but not suggested to the user */}
          {qc.reasons
            .filter((r) => !r.startsWith("[clone_action]"))
            .map((r, i) => (
              <li key={i}>{r.replace(/^\[[a-z_]+\]\s*/, "")}</li>
            ))}
        </ul>
      </Card>
      {sample.rescue && (
        <Card title="Troubleshooting" help="troubleshooting">
          <h3 className="tp-subhead">{sample.rescue.title}</h3>
          <ol className="tp-list tp-list--numbered">
            {sample.rescue.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </Card>
      )}
    </>
  );
}
