import { useState } from "react";
import { api } from "../../api/client";
import type { AnalysisRecord, RecordSample } from "../../api/types";
import { Button } from "../../design/components/Button";
import { Card } from "../../design/components/Card";
import { allelesToCsv, buildMarkdown, download } from "../../lib/export";
import { chromatogramSvg, componentSvg, htmlComponentSvg } from "../../lib/figure";
import { forwardViews, reverseViews } from "./chromatogram/views";
import { AlleleTable } from "./outcome/AlleleTable";
import { NucleotideQuilt } from "./outcome/NucleotideQuilt";
import { SizesFigure } from "./outcome/OutcomeTab";

/** The printable report for one sample, or "all" of them, in a tab of its own; its button saves it as PDF. */
function openReport(recordId: string, sampleId: string): boolean {
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  return window.open(`${base}/analyses/${encodeURIComponent(recordId)}/report?sample=${encodeURIComponent(sampleId)}`, "_blank") !== null;
}

export function ExportTab({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  const base = sample.file_name.replace(/\.ab1$/i, "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The tracks the Chromatogram tab opens on, reverse reads included
  const chromatogram = async (): Promise<string | null> => {
    if (!sample.trace_file) {
      setError("This sample has no trace to draw");
      return null;
    }
    setBusy(true);
    setError(null);
    try {
      const pair = record.core.reverse_reference && sample.paired_read ? sample.paired_read : null;
      const [reference, edited, reverseRef, reverseRead] = await Promise.all([
        api.getTrace(record.id, record.core.reference.trace_file),
        api.getTrace(record.id, sample.trace_file),
        pair && record.core.reverse_reference ? api.getTrace(record.id, record.core.reverse_reference.trace_file) : null,
        pair ? api.getTrace(record.id, pair.trace_file) : null,
      ]);
      const tracks = forwardViews(record, sample, reference, edited);
      if (pair && record.core.reverse_reference && reverseRef && reverseRead) {
        tracks.push(...reverseViews(pair, record.core.reverse_reference.guide_hit, reverseRef, reverseRead));
      }
      return chromatogramSvg(tracks);
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const sizesTitle = sample.hdr ? "Allele sizes" : "Indel sizes";

  return (
    <Card title="Export" help="exportFiles">
      <div className="tp-row">
        <Button onClick={() => download(`${record.id}.json`, JSON.stringify(record, null, 2), "application/json")}>Analysis JSON</Button>
        <Button onClick={() => download(`${base}_alleles.csv`, allelesToCsv(sample), "text/csv")}>Allele table CSV</Button>
        <Button onClick={() => download(`${base}_report.md`, buildMarkdown(record, sample), "text/markdown")}>Report Markdown</Button>
        <Button disabled={busy} onClick={async () => {
          const svg = await chromatogram();
          if (svg) download(`${base}_chromatogram.svg`, svg, "image/svg+xml");
        }}>Chromatogram SVG</Button>
        {record.mode !== "BASE_EDITING" && (
          <Button onClick={() => download(`${base}_${sizesTitle.toLowerCase().replace(" ", "_")}.svg`, componentSvg(<SizesFigure record={record} sample={sample} />), "image/svg+xml")}>
            {sizesTitle} SVG
          </Button>
        )}
        {record.mode !== "BASE_EDITING" && sample.alleles.some((a) => a.category !== "OTHER") && (
          <Button onClick={() => download(`${base}_alleles.svg`, htmlComponentSvg(<AlleleTable alleles={sample.alleles} cutIndex={record.core.guide_hit.cut_index} />), "image/svg+xml")}>
            Allele table SVG
          </Button>
        )}
        {record.mode === "BASE_EDITING" && sample.base_editing && (
          <Button onClick={() => download(`${base}_base_conversion.svg`, htmlComponentSvg(<NucleotideQuilt result={sample.base_editing!} />), "image/svg+xml")}>
            Base conversion SVG
          </Button>
        )}
        <Button variant="primary" onClick={() => {
          if (!openReport(record.id, sample.sample_id)) setError("Allow pop-ups to open the report");
        }}>Report PDF</Button>
        {record.samples.length > 1 && (
          <Button variant="primary" onClick={() => {
            if (!openReport(record.id, "all")) setError("Allow pop-ups to open the report");
          }}>Report PDF, all {record.samples.length} samples</Button>
        )}
      </div>
      {error && <p className="tp-error">{error}</p>}
    </Card>
  );
}
