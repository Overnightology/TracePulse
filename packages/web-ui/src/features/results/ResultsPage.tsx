import { SequenceTab } from "../sequence/SequenceTab";
import { ChromatogramTab } from "./chromatogram/ChromatogramTab";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { AnalysisRecord, RecordSample } from "../../api/types";
import { Breadcrumb } from "../../design/components/Breadcrumb";
import { Tabs, type TabItem } from "../../design/components/Tabs";
import { formatDate, MODE_LABEL, SOURCE_LABEL } from "../../lib/format";
import { HUMAN, scientificName } from "../../lib/species";
import { useAsync } from "../../lib/useAsync";
import { ExportTab } from "./ExportTab";
import { QualityTab } from "./QualityTab";
import { SummaryStrip } from "./SummaryStrip";
import { OutcomeTab } from "./outcome/OutcomeTab";
import { IssueNotices } from "./IssueNotices";
import { Masthead } from "../new-analysis/Masthead";
import { CohortTab } from "./CohortTab";
import { useSite } from "../../lib/publicSite";

export function resultTabs(record: AnalysisRecord, sample: RecordSample, onSelectSample?: (sampleId: string) => void): TabItem[] {
  const tabs: TabItem[] = [
    // TABS: later tasks prepend their tab entries directly below this comment
    { value: "outcome", label: "Outcome", content: <OutcomeTab record={record} sample={sample} /> },
  ];
  if (record.samples.length > 1) {
    tabs.push({
      value: "cohort",
      label: `Cohort (${record.samples.length})`,
      content: <CohortTab record={record} onSelectSample={onSelectSample ?? (() => undefined)} />,
    });
  }
  tabs.push(
    { value: "chromatogram", label: "Chromatogram", content: <ChromatogramTab record={record} sample={sample} /> },
    { value: "sequence", label: "Sequence", content: <SequenceTab record={record} sample={sample} /> },
    { value: "quality", label: "Quality", content: <QualityTab recordId={record.id} sample={sample} /> },
    { value: "export", label: "Export", content: <ExportTab record={record} sample={sample} /> },
  );
  return tabs;
}

export function ResultsPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { public: onPublic } = useSite();
  const { data: record, error, loading } = useAsync(() => api.getAnalysis(id), [id]);
  if (loading || error || !record) {
    return (
      <>
        <Masthead home />
        {loading ? <p className="tp-muted">Loading…</p> : <p className="tp-error">{error?.message ?? "Analysis not found"}</p>}
      </>
    );
  }

  const sample =
    record.samples.find((s) => s.sample_id === params.get("sample")) ?? record.samples.find((s) => !s.error) ?? record.samples[0];

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { replace: true });
  };
  const tabs = resultTabs(record, sample, (sampleId) => {
    const next = new URLSearchParams(params);
    next.set("sample", sampleId);
    next.set("tab", "outcome");
    setParams(next, { replace: true });
  });
  const tab = tabs.some((t) => t.value === params.get("tab")) ? (params.get("tab") as string) : tabs[0].value;
  // Copies of the locus the rule engine judged genotypes against; unset means the default 2
  const copies = record.cell_line ? record.cell_line.genotype_copies : record.settings.locus_copies ?? null;
  const meta = [
    MODE_LABEL[record.mode],
    record.settings.sample_source && SOURCE_LABEL[record.settings.sample_source],
    // A non-human target is named with its species, so it cannot be read as the human gene
    record.target?.gene_symbol &&
      (record.target.species && record.target.species !== HUMAN.id
        ? `${record.target.gene_symbol} (${scientificName(record.target.species)})`
        : record.target.gene_symbol),
    record.cell_line && [record.cell_line.name ?? record.cell_line.query, record.cell_line.ploidy?.label].filter(Boolean).join(", "),
    copies && `${copies} ${copies === 1 ? "copy" : "copies"} at cut`,
    `${record.samples.length} sample${record.samples.length === 1 ? "" : "s"}`,
    // The version that made these results, which is what a methods section cites
    record.software?.version && `TracePulse v${record.software.version}`,
    formatDate(record.created_at),
  ].filter(Boolean);

  return (
    <>
      <Masthead home />
      <header className="tp-page-head">
        <div>
          <Breadcrumb items={[onPublic ? { label: "New analysis", to: "/" } : { label: "History", to: "/history" }, { label: record.name }]} />
          <h1>{record.name}</h1>
          <p className="tp-meta">{meta.join(" · ")}</p>
        </div>
        <div className="tp-head-actions">
          <Link to={`/new?from=${encodeURIComponent(record.id)}`} className="tp-btn tp-btn--secondary tp-btn--md" data-testid="reanalyse">
            Reanalyse
          </Link>
          <Link to="/manual" className="tp-btn tp-btn--ghost tp-btn--md">
            Manual
          </Link>
          {!onPublic && (
            <Link to="/settings/model" className="tp-btn tp-btn--ghost tp-btn--md">
              Model
            </Link>
          )}
        </div>
      </header>
      {record.target?.status === "UNRESOLVED" && <p className="tp-notice">{record.target.message}</p>}
      <IssueNotices issues={[...(record.design_checks ?? []), ...(record.cohort_issues ?? []), ...(record.cell_line?.issues ?? [])]} />
      {/* The Cohort tab covers every sample, so the one-sample picker and summary stand aside */}
      {record.samples.length > 1 && tab !== "cohort" && (
        <div className="tp-sample-picker">
          <label htmlFor="sample">Sample</label>
          <select id="sample" className="tp-select" value={sample.sample_id} onChange={(e) => update("sample", e.target.value)}>
            {record.samples.map((s) => (
              <option key={s.sample_id} value={s.sample_id}>
                {s.file_name}
                {s.error ? " (failed)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      {sample.error && tab !== "cohort" ? (
        <>
          <div className="tp-panel tp-panel--bad" role="alert">
            <strong>{sample.file_name}</strong>
            <p>{sample.error.message}</p>
          </div>
          {/* The rest of the run stays one click away */}
          {record.samples.length > 1 && (
            <Tabs value="cohort" onChange={(v) => update("tab", v)} items={tabs.filter((t) => t.value === "cohort")} />
          )}
        </>
      ) : (
        <>
          {tab !== "cohort" && <SummaryStrip record={record} sample={sample} />}
          {tab !== "cohort" && sample.warnings.map((w, i) => (
            <p key={i} className="tp-notice">{w}</p>
          ))}
          <Tabs value={tab} onChange={(v) => update("tab", v)} items={tabs} />
        </>
      )}
    </>
  );
}
