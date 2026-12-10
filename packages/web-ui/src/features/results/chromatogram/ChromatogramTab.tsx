import { useEffect, useState } from "react";
import { api } from "../../../api/client";
import type { AnalysisRecord, GuideHit, Nucleotide, PairedRead, RecordSample } from "../../../api/types";
import { Button } from "../../../design/components/Button";
import { HelpTip } from "../../../design/components/HelpTip";
import { Segmented, type SegmentedOption } from "../../../design/components/Segmented";
import { useAsync } from "../../../lib/useAsync";
import { Chromatogram } from "./Chromatogram";
import { cutStart, forwardViews, reverseViews, SPAN } from "./views";

const SPANS: SegmentedOption<string>[] = [30, 60, 90].map((n) => ({ value: String(n), label: `${n} nt` }));
const BASES: Nucleotide[] = ["A", "C", "G", "T"];
const STEP = 5;

/** Keys go to these when they have focus; ←/→ move the trace only from elsewhere on the page. */
const OWNS_ARROWS = "input, select, textarea, [contenteditable], [role=tab], [role=radio], [role=slider], [role=option], [role=listbox]";

export function ChromatogramTab({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  const reference = useAsync(() => api.getTrace(record.id, record.core.reference.trace_file), [record.id]);
  const edited = useAsync(
    () => (sample.trace_file ? api.getTrace(record.id, sample.trace_file) : Promise.reject(new Error("No trace for this sample"))),
    [record.id, sample.trace_file]
  );
  // A phone has room for the letters of 30 bases, not 60
  const [span, setSpan] = useState(() => (typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px)").matches ? 30 : SPAN));
  // Opens on the cut; a new sample opens on its own cut, at the zoom already chosen
  const initial = cutStart(record, sample);
  const [start, setStart] = useState(() => cutStart(record, sample, span));
  const [channels, setChannels] = useState<Record<Nucleotide, boolean>>({ A: true, C: true, G: true, T: true });
  const [showSubtraction, setShowSubtraction] = useState(false);
  // Runs only when the cut moves (a new sample), not on zoom, which keeps its own place
  useEffect(() => setStart(cutStart(record, sample, span)), [initial]);

  const maxStart = edited.data ? Math.max(0, edited.data.peak_locations.length - span) : 0;
  const clamp = (n: number) => Math.min(maxStart, Math.max(0, n));
  const step = (by: number) => setStart((cur) => clamp(cur + by));
  // Zooming keeps the middle of the window where it was
  const zoom = (next: number) => {
    setStart((cur) => Math.min(Math.max(0, (edited.data?.peak_locations.length ?? next) - next), Math.max(0, cur + Math.round((span - next) / 2))));
    setSpan(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest(OWNS_ARROWS)) return;
      e.preventDefault();
      setStart((cur) => Math.min(maxStart, Math.max(0, cur + (e.key === "ArrowLeft" ? -STEP : STEP))));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maxStart]);

  const error = reference.error ?? edited.error;
  if (error) return <p className="tp-error">{error.message}</p>;
  if (!reference.data || !edited.data) return <p className="tp-muted">Loading traces…</p>;

  return (
    <div className="tp-chrom-tab">
      <div className="tp-toolbar">
        <label htmlFor="chrom-pos">Position</label>
        <Button size="sm" onClick={() => step(-STEP)} title={`Back ${STEP} bases (←)`} aria-label={`Back ${STEP} bases`}>
          ←
        </Button>
        <input id="chrom-pos" className="tp-chrom-slider" type="range" min={0} max={maxStart} value={Math.min(start, maxStart)} onChange={(e) => setStart(Number(e.target.value))} />
        <Button size="sm" onClick={() => step(STEP)} title={`Forward ${STEP} bases (→)`} aria-label={`Forward ${STEP} bases`}>
          →
        </Button>
        <span className="num tp-muted">{start + 1}–{start + span}</span>
        <Button size="sm" onClick={() => setStart(clamp(cutStart(record, sample, span)))}>Go to cut</Button>
        <Segmented label="Bases shown" value={String(span)} options={SPANS} onChange={(v) => zoom(Number(v))} testId="chrom-span" />
        <div className="tp-channels" role="group" aria-label="Dye channels shown">
          {BASES.map((base) => (
            <button
              key={base}
              type="button"
              className={`tp-channel tp-channel--${base.toLowerCase()}`}
              aria-pressed={channels[base]}
              aria-label={`${base} trace`}
              title={`${channels[base] ? "Hide" : "Show"} the ${base} trace`}
              onClick={() => setChannels((cur) => ({ ...cur, [base]: !cur[base] }))}
            >
              {base}
            </button>
          ))}
        </div>
        <HelpTip topic="chromatogram" />
        <label className="tp-switch">
          <input type="checkbox" checked={showSubtraction} onChange={(e) => setShowSubtraction(e.target.checked)} />
          <span>Subtract reference</span>
          <HelpTip topic="subtraction" />
        </label>
      </div>
      {forwardViews(record, sample, reference.data, edited.data, start, showSubtraction, span, channels).map(({ label, view }, i) => (
        <Chromatogram key={i} label={label} {...view} />
      ))}
      {sample.paired_read && record.core.reverse_reference && (
        <ReverseReads
          recordId={record.id}
          pair={sample.paired_read}
          referenceFile={record.core.reverse_reference.trace_file}
          hit={record.core.reverse_reference.guide_hit}
          span={span}
          channels={channels}
          shift={start - cutStart(record, sample, span)}
          subtract={showSubtraction}
        />
      )}
    </div>
  );
}

function ReverseReads({
  recordId,
  pair,
  referenceFile,
  hit,
  span,
  channels,
  shift,
  subtract,
}: {
  recordId: string;
  pair: PairedRead;
  referenceFile: string;
  hit: GuideHit;
  span?: number;
  channels?: Partial<Record<Nucleotide, boolean>>;
  shift: number;
  subtract: boolean;
}) {
  const reference = useAsync(() => api.getTrace(recordId, referenceFile), [recordId, referenceFile]);
  const edited = useAsync(() => api.getTrace(recordId, pair.trace_file), [recordId, pair.trace_file]);
  const error = reference.error ?? edited.error;
  if (error) return <p className="tp-error">{error.message}</p>;
  if (!reference.data || !edited.data) return <p className="tp-muted">Loading reverse reads…</p>;
  return (
    <>
      <h3 className="tp-subhead">
        Reverse read <HelpTip topic="reverseRead" />
      </h3>
      {reverseViews(pair, hit, reference.data, edited.data, span, channels, shift, subtract).map(({ label, view }, i) => (
        <Chromatogram key={i} label={label} {...view} />
      ))}
    </>
  );
}
