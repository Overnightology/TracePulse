import { useState } from "react";
import { api } from "../../api/client";
import type { AnalysisRecord, RecordSample, SequenceTrack } from "../../api/types";
import { Button } from "../../design/components/Button";
import { HelpTip } from "../../design/components/HelpTip";
import { Segmented, type SegmentedOption } from "../../design/components/Segmented";
import { useAsync } from "../../lib/useAsync";
import { useCopyFeedback } from "../../lib/useCopy";
import { LinearMap } from "./LinearMap";
import { SequenceView } from "./SequenceView";

type Source = "amplicon" | "genomic" | "transcript" | "protein";

function jumpTo(position: number) {
  for (const el of document.querySelectorAll<HTMLElement>("[data-row-start]")) {
    if (position >= Number(el.dataset.rowStart) && position < Number(el.dataset.rowEnd)) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
  }
}

export function SequenceTab({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  const [source, setSource] = useState<Source>("amplicon");
  const [protein, setProtein] = useState("ensembl");
  const structures = useAsync(() => api.getStructures(record.id), [record.id]);
  const ctx = useAsync(() => api.getSequence(record.id, sample.sample_id, protein), [record.id, sample.sample_id, protein]);

  const options: SegmentedOption<Source>[] = [{ value: "amplicon", label: "Amplicon" }];
  if (ctx.data?.genomic) options.push({ value: "genomic", label: "Genomic region" });
  if (ctx.data?.transcript) options.push({ value: "transcript", label: "Transcript" });
  if (ctx.data?.protein) options.push({ value: "protein", label: "Protein" });

  let track: SequenceTrack | null = null;
  if (ctx.data) {
    const tracks = { amplicon: ctx.data.amplicon, genomic: ctx.data.genomic, transcript: ctx.data.transcript, protein: ctx.data.protein };
    track = tracks[source] ?? ctx.data.amplicon;
  }

  const { copied, copy } = useCopyFeedback();

  return (
    <div className="tp-seq-tab">
      <div className="tp-toolbar">
        <Segmented label="Sequence source" value={source} options={options} onChange={setSource} testId="sequence-source" />
        <HelpTip topic="sequenceView" />
        {source === "protein" && (
          <>
            <select className="tp-select tp-select--inline" aria-label="Protein source" value={protein} onChange={(e) => setProtein(e.target.value)}>
              <option value="ensembl">Ensembl</option>
              {(structures.data?.structures ?? []).map((id) => (
                <option key={id} value={`pdb:${id}_1`}>
                  PDB {id}
                </option>
              ))}
            </select>
            <HelpTip topic="proteinSource" />
          </>
        )}
      </div>
      {!record.target && <p className="tp-note">Add a gene to see the genomic region, transcript and protein</p>}
      {ctx.loading && <p className="tp-muted">Loading sequence…</p>}
      {ctx.error && <p className="tp-error">{ctx.error.message}</p>}
      {track && (
        <>
          <div className="tp-seq-head">
            <div>
              <span className="tp-seq-name">{track.name}</span>
              <span className="num tp-muted" style={{ marginLeft: "var(--s2)" }}>
                {track.sequence.length} {track.kind === "protein" ? "aa" : "bp"}
              </span>
            </div>
            <Button
              size="sm"
              onClick={() => copy(`>${track.name}\n${track.sequence}\n`)}
            >
              {copied ? "Copied FASTA!" : "Copy FASTA"}
            </Button>
          </div>
          {track === ctx.data?.genomic && (
            <p className="tp-note">Rescue primers (Quality tab) are designed on this sequence.</p>
          )}
          <LinearMap track={track} onJump={jumpTo} />
          <SequenceView track={track} />
        </>
      )}
      {ctx.data?.notes.map((n, i) => (
        <p key={i} className="tp-note">{n}</p>
      ))}
    </div>
  );
}
