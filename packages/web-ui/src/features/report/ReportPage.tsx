import { useEffect, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { AnalysisRecord, RecordSample, ViewerTrace } from "../../api/types";
import { Button } from "../../design/components/Button";
import { Card } from "../../design/components/Card";
import { Mark } from "../../design/components/Mark";
import { chromatogramSvg } from "../../lib/figure";
import { forwardViews } from "../results/chromatogram/views";
import { formatDate, MODE_LABEL, SOURCE_LABEL } from "../../lib/format";
import { scientificName } from "../../lib/species";
import { useAsync } from "../../lib/useAsync";
import { getTheme } from "../../lib/theme";
import { describeDesign, describePeg } from "../new-analysis/describe";
import { IssueNotices } from "../results/IssueNotices";
import { OutcomeTab } from "../results/outcome/OutcomeTab";
import { QcDetails } from "../results/QualityTab";
import { SummaryStrip } from "../results/SummaryStrip";

// The engine's defaults for the trace decomposition (packages/engine-dsp/tracepulse_dsp/alignment.py)
const DEFAULT_SHIFT_RANGE: [number, number] = [-15, 10];

type Row = [string, ReactNode];

/** Label and value pairs; rows without a value are left out. */
function Facts({ rows }: { rows: Row[] }) {
  return (
    <dl className="tp-dl tp-report-facts">
      {rows
        .filter(([, v]) => v !== null && v !== undefined && v !== "")
        .map(([k, v]) => (
          <div key={k} className="tp-report-fact">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

const mono = (text: string) => <span className="mono tp-report-seq">{text}</span>;
const range = ([a, b]: [number, number]) => `${a} to ${b > 0 ? "+" : ""}${b} nt`;

export function runRows(record: AnalysisRecord): Row[] {
  const sw = record.software;
  return [
    ["TracePulse version", sw ? `v${sw.version}${sw.commit ? ` (${sw.commit})` : ""}` : "Not recorded (analysed before versions were recorded)"],
    ["Report made with", `v${__APP_VERSION__}`],
    ["Analysis ID", mono(record.id)],
    ["Analysed", formatDate(record.created_at)],
    ["Editing type", MODE_LABEL[record.mode]],
    ["Samples", SOURCE_LABEL[record.settings.sample_source]],
  ];
}

/** `batch` leaves out the count of other samples, which a report holding all of them has no need of. */
export function fileRows(record: AnalysisRecord, sample: RecordSample, batch = false): Row[] {
  return [
    ["Reference", mono(record.core.reference.file_name)],
    ["Reverse reference", record.core.reverse_reference ? mono(record.core.reverse_reference.file_name) : null],
    ["Edited sample", mono(sample.file_name)],
    ["Paired reverse read", sample.paired_read ? mono(sample.paired_read.file_name) : null],
    ["Other samples", !batch && record.samples.length > 1 ? `${record.samples.length - 1} more in this analysis` : null],
  ];
}

export function designRows(record: AnalysisRecord): Row[] {
  const s = record.settings;
  const hit = record.core.guide_hit;
  const hit2 = record.core.guide_hit_2;
  const peg = record.core.peg_design;
  const hdr = record.core.hdr_design;
  return [
    ["sgRNA (5′→3′)", mono(hit.guide)],
    ["PAM", mono(s.pam)],
    ["Guide on reference", `${hit.strand} strand, protospacer bases ${hit.protospacer_start + 1}–${hit.protospacer_end}, cut after base ${hit.cut_index}${hit.pam_stripped ? " (PAM removed from the input)" : ""}`],
    ["Second sgRNA", s.guide2 ? mono(s.guide2) : null],
    ["Second guide on reference", hit2 ? `${hit2.strand} strand, cut after base ${hit2.cut_index}` : null],
    ["Base editor", s.base_editor ? `${s.base_editor.type}, window positions ${s.base_editor.window_start}–${s.base_editor.window_end}` : null],
    ["Donor ssODN", s.donor_sequence ? mono(s.donor_sequence) : null],
    ["Donor design", hdr ? describeDesign(hdr) : null],
    ["pegRNA extension", s.pegrna_extension ? mono(s.pegrna_extension) : null],
    ["pegRNA design", peg ? describePeg(peg) : null],
  ];
}

export function targetRows(record: AnalysisRecord): Row[] {
  const t = record.target;
  const cl = record.cell_line;
  const copies = cl ? cl.genotype_copies : record.settings.locus_copies ?? null;
  return [
    ["Species", t ? scientificName(t.species ?? "homo_sapiens") : null],
    ["Gene", t?.gene_symbol ?? (t ? `${t.query} (not resolved)` : null)],
    ["Transcript", t?.transcript_id ? mono(t.transcript_id) : null],
    ["UniProt", t?.uniprot_accession ? mono(t.uniprot_accession) : null],
    ["Cell line", cl ? [cl.name ?? cl.query, cl.accession, cl.ploidy?.label].filter(Boolean).join(" · ") : record.settings.cell_line ?? null],
    ["Copies of the locus", copies ? `${copies} (${record.settings.locus_copies ? "set on the form" : "DepMap"})` : "2 (default)"],
  ];
}

export function parameterRows(sample: RecordSample): Row[] {
  const a = sample.alignment;
  const retry = sample.dsp_retry?.improved ? sample.dsp_retry : null;
  return [
    ["Indel range fitted", retry ? `${range(retry.shift_range)} (re-run)` : `${range(DEFAULT_SHIFT_RANGE)}`],
    ["Decomposition window", a ? `edited bases ${a.window_start + 1}–${a.window_end} (${a.window_end - a.window_start} bases)` : null],
    ["QC region", a ? `bases ${a.qc_region_start + 1}–${a.qc_region_end}` : null],
    ["Cut in edited read", a ? `after base ${a.cut_index_edited} (offset ${a.seq_offset >= 0 ? "+" : ""}${a.seq_offset} from the reference)` : null],
  ];
}

/** One sample's results: its error, or the summary, chromatograms, Outcome figures and every QC metric. */
function SampleResults({ record, sample, traces, nested = false }: { record: AnalysisRecord; sample: RecordSample; traces: [ViewerTrace, ViewerTrace] | null; nested?: boolean }) {
  // Under a sample's own heading in the combined report, a level down
  const Heading = nested ? "h3" : "h2";
  if (sample.error) {
    return (
      <div className="tp-panel tp-panel--bad" role="alert">
        <strong>{sample.file_name}</strong>
        <p>{sample.error.message}</p>
      </div>
    );
  }
  return (
    <>
      <Heading className="tp-report-section">Results</Heading>
      <SummaryStrip record={record} sample={sample} />
      {sample.warnings.map((w, i) => (
        <p key={i} className="tp-notice">{w}</p>
      ))}
      {traces && (
        <Card title="Chromatograms around the cut">
          <div className="tp-report-figure" dangerouslySetInnerHTML={{ __html: chromatogramSvg(forwardViews(record, sample, traces[0], traces[1])) }} />
        </Card>
      )}
      <div className="tp-stack-y">
        <OutcomeTab record={record} sample={sample} printed />
      </div>
      <Heading className="tp-report-section">Quality</Heading>
      <div className="tp-stack-y">
        <QcDetails sample={sample} />
      </div>
    </>
  );
}

/**
 * The printable report, for one sample or, with `?sample=all`, every sample of the analysis: how
 * it was run (version, files, guide, every parameter), then the Outcome and Quality results drawn
 * by the same components as the app. In the combined report the run, design and target are given
 * once and each sample starts on a page of its own.
 */
/**
 * The report is printed, so it is light whatever the app's theme. The page is switched for as
 * long as the report is open, without saving that as the visitor's choice.
 */
function useLightPage(): void {
  useEffect(() => {
    const previous = getTheme();
    document.documentElement.setAttribute("data-theme", "light");
    return () => document.documentElement.setAttribute("data-theme", previous);
  }, []);
}

export function ReportPage() {
  useLightPage();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const batch = params.get("sample") === "all";
  const { data, error } = useAsync(async () => {
    const record = await api.getAnalysis(id);
    const one = record.samples.find((s) => s.sample_id === params.get("sample")) ?? record.samples[0];
    const samples = batch ? record.samples : one ? [one] : [];
    // The chromatograms are a nicety; the report stands without them
    const drawn = (s: RecordSample) => Boolean(s.trace_file) && !s.error;
    const reference = samples.some(drawn) ? api.getTrace(record.id, record.core.reference.trace_file) : null;
    const traces = await Promise.all(
      samples.map((s) =>
        reference && drawn(s)
          ? Promise.all([reference, api.getTrace(record.id, s.trace_file!)]).catch(() => null)
          : null
      )
    );
    return { record, samples, traces };
  }, [id, params.get("sample")]);

  // The browser offers the page title as the name of the saved PDF
  useEffect(() => {
    if (!data) return;
    const previous = document.title;
    document.title = batch || data.samples.length !== 1
      ? `${data.record.name} report`
      : `${data.samples[0].file_name.replace(/\.ab1$/i, "")} report`;
    return () => {
      document.title = previous;
    };
  }, [data, batch]);

  if (error) return <p className="tp-error">{error.message}</p>;
  if (!data) return <p className="tp-muted tp-report">Preparing the report…</p>;
  const { record, samples, traces } = data;
  if (samples.length === 0) return <p className="tp-muted tp-report">This analysis has no samples</p>;
  const issues = [...(record.design_checks ?? []), ...(record.cohort_issues ?? []), ...(record.cell_line?.issues ?? [])];

  return (
    <article className="tp-report" data-testid="report">
      <div className="tp-report-bar">
        <Button variant="primary" onClick={() => window.print()}>
          Save as PDF
        </Button>
      </div>
      <header className="tp-report-head">
        <div className="tp-report-brand" aria-label="TracePulse">
          <Mark size={56} />
          <span className="tp-report-wordmark">
            Trace<span className="tp-report-wordmark-accent">Pulse</span>
          </span>
        </div>
        <p className="tp-label">Sanger editing report</p>
        <h1>{record.name}</h1>
        <p className="tp-meta mono">{batch ? `${samples.length} sample${samples.length === 1 ? "" : "s"}` : samples[0].file_name}</p>
      </header>

      {batch ? (
        <>
          <div className="tp-report-grid">
            <Card title="Run">
              <Facts rows={runRows(record)} />
            </Card>
            <Card title="Guide and design">
              <Facts rows={designRows(record)} />
            </Card>
            <Card title="Target and cells">
              <Facts rows={targetRows(record)} />
            </Card>
          </div>
          <IssueNotices issues={issues} />
          {samples.map((sample, i) => (
            <section key={sample.sample_id} className="tp-report-sample">
              <h2 className="tp-report-sample-title mono">{sample.file_name}</h2>
              <div className="tp-report-grid">
                <Card title="Sequencing files">
                  <Facts rows={fileRows(record, sample, true)} />
                </Card>
                <Card title="Analysis parameters">
                  <Facts rows={parameterRows(sample)} />
                </Card>
              </div>
              <SampleResults record={record} sample={sample} traces={traces[i]} nested />
            </section>
          ))}
        </>
      ) : (
        <>
          <div className="tp-report-grid">
            <Card title="Run">
              <Facts rows={runRows(record)} />
            </Card>
            <Card title="Sequencing files">
              <Facts rows={fileRows(record, samples[0])} />
            </Card>
            <Card title="Guide and design">
              <Facts rows={designRows(record)} />
            </Card>
            <Card title="Target and cells">
              <Facts rows={targetRows(record)} />
            </Card>
            <Card title="Analysis parameters">
              <Facts rows={parameterRows(samples[0])} />
            </Card>
          </div>
          <IssueNotices issues={issues} />
          <SampleResults record={record} sample={samples[0]} traces={traces[0]} />
        </>
      )}
      <footer className="tp-report-foot">
        TracePulse {record.software ? `v${record.software.version}` : ""} · report printed {formatDate(new Date().toISOString())}
      </footer>
    </article>
  );
}
