import { useEffect, useMemo, useRef } from "react";
import { api } from "../../../api/client";
import type { AlleleStructure, AnalysisRecord, PredictedModel, RecordSample } from "../../../api/types";
import { pct } from "../../../lib/format";
import { useAsync } from "../../../lib/useAsync";
import { IssueNotices } from "../IssueNotices";

const BAND_LABEL: Record<NonNullable<PredictedModel["cut_residue_band"]>, string> = {
  VERY_HIGH: "very high",
  CONFIDENT: "confident",
  LOW: "low",
  VERY_LOW: "very low",
};

const RED = { r: 220, g: 38, b: 38 };
const ORANGE = { r: 234, g: 140, b: 0 };

interface Mark {
  residue_number?: number;
  start_residue_number?: number;
  end_residue_number?: number;
  color: { r: number; g: number; b: number };
  representation?: string;
}

function MolstarView({ url, format, marks, label }: { url: string; format: "cif" | "pdb"; marks: Mark[]; label: string }) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const markKey = JSON.stringify(marks);

  useEffect(() => {
    const el = viewerRef.current;
    const Plugin = (window as any).PDBeMolstarPlugin;
    if (!el || !Plugin) return;
    const viewer = new Plugin();
    viewer.render(el, {
      customData: { url, format },
      alphafoldView: true,
      hideControls: true,
      hideCanvasControls: ["expand", "selection", "animation"],
      bgColor: { r: 255, g: 255, b: 255 },
    });
    const data = JSON.parse(markKey) as Mark[];
    const subscription = data.length
      ? viewer.events.loadComplete.subscribe(() => viewer.visual.select({ data }))
      : null;
    return () => {
      subscription?.unsubscribe();
      viewer.plugin?.dispose?.();
      el.innerHTML = "";
    };
  }, [url, format, markKey]);

  return (
    <div className="tp-structure-viewer" role="img" aria-label={label}>
      <div ref={viewerRef} />
    </div>
  );
}

function WildTypePanel({ model }: { model: PredictedModel }) {
  const marks: Mark[] = [
    ...(model.cut_residue ? [{ residue_number: model.cut_residue, color: RED, representation: "ball-and-stick" }] : []),
    ...(model.ptc_residue ? [{ residue_number: model.ptc_residue, color: ORANGE, representation: "ball-and-stick" }] : []),
  ];
  return (
    <figure className="tp-structure-panel">
      <figcaption className="tp-structure-title">Wild type <span className="tp-muted">· AlphaFold</span></figcaption>
      <MolstarView url={model.model_url} format="cif" marks={marks} label="Wild-type protein structure" />
      <p className="tp-note">
        {model.id} · mean pLDDT {model.mean_plddt.toFixed(1)}
        {model.cut_residue !== null && model.cut_residue_plddt !== null && model.cut_residue_band && (
          <> · cut residue {model.cut_residue}: pLDDT {model.cut_residue_plddt.toFixed(0)} ({BAND_LABEL[model.cut_residue_band]})</>
        )}
        {model.ptc_residue !== null && <> · early stop at residue {model.ptc_residue}</>}
      </p>
    </figure>
  );
}

function AllelePanel({ recordId, sampleId }: { recordId: string; sampleId: string }) {
  const result = useAsync(() => api.getAlleleStructure(recordId, sampleId), [recordId, sampleId]);
  const s: AlleleStructure | null = result.data;
  const pdb = s?.model?.pdb_data ?? null;
  const url = useMemo(() => (pdb ? URL.createObjectURL(new Blob([pdb], { type: "chemical/x-pdb" })) : null), [pdb]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const title = (
    <figcaption className="tp-structure-title">
      Top allele{s?.allele ? ` ${s.allele}` : ""} <span className="tp-muted">· ESMFold{s?.frequency != null ? ` · ${pct(s.frequency)} of reads` : ""}</span>
    </figcaption>
  );
  let body;
  if (result.error) body = <p className="tp-error">{result.error.message}</p>;
  else if (!s) body = <p className="tp-muted tp-structure-empty">Predicting the edited protein with ESMFold…</p>;
  else if (!s.model || !url) body = <p className="tp-muted tp-structure-empty">{s.message ?? "No model"}</p>;
  else {
    // A frameshift allele reads out of frame from the cut to its early stop
    const tailEnd = s.residues ?? 0;
    const marks: Mark[] = [
      ...(s.cut_residue && s.ptc_residue !== null && tailEnd > s.cut_residue ? [{ start_residue_number: s.cut_residue + 1, end_residue_number: tailEnd, color: ORANGE }] : []),
      ...(s.cut_residue ? [{ residue_number: s.cut_residue, color: RED, representation: "ball-and-stick" }] : []),
    ];
    body = <MolstarView url={url} format="pdb" marks={marks} label="Top allele protein structure" />;
  }
  return (
    <figure className="tp-structure-panel">
      {title}
      {body}
      {s && (
        <p className="tp-note">
          {s.residues !== null && <>{s.residues} residues</>}
          {s.model && <> · mean pLDDT {s.model.mean_plddt.toFixed(1)}</>}
          {s.ptc_residue !== null && <> · stops at residue {s.ptc_residue}</>}
        </p>
      )}
    </figure>
  );
}

export function StructureViewer({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  const accession = record.target?.uniprot_accession ?? null;
  const structures = useAsync(
    () => (accession ? api.getStructures(record.id, sample.sample_id) : Promise.resolve(null)),
    [record.id, sample.sample_id, accession]
  );
  if (!accession) return <p className="tp-muted">No UniProt accession for this target</p>;
  let wildType;
  if (structures.error) wildType = <p className="tp-error">{structures.error.message}</p>;
  else if (!structures.data) wildType = <p className="tp-muted">Loading structure…</p>;
  else if (!structures.data.predicted) wildType = <p className="tp-muted">No AlphaFold model for {accession}</p>;
  else wildType = <WildTypePanel model={structures.data.predicted} />;
  const knockout = sample.biology?.knockout;
  const hasAlleles = !!knockout && !knockout.gated;
  const notes = structures.data?.predicted?.rule_notes ?? [];
  return (
    <>
      <div className={hasAlleles ? "tp-structure-pair" : undefined}>
        {wildType}
        {hasAlleles && <AllelePanel recordId={record.id} sampleId={sample.sample_id} />}
      </div>
      {notes.length > 0 && (
        <div className="tp-structure-notes" data-testid="structure-notes">
          <IssueNotices issues={notes} />
        </div>
      )}
    </>
  );
}
