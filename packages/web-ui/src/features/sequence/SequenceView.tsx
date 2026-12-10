import { useMemo, useRef } from "react";
import type { SequenceTrack } from "../../api/types";
import { useElementWidth } from "../../lib/useElementWidth";
import { assignLanes, basesPerRow, complement, cutsInRow, translateRow, wrapRows, type Row } from "./layout";

function SequenceRow({ track, row }: { track: SequenceTrack; row: Row }) {
  const seq = track.sequence.slice(row.start, row.end);
  const lanes = assignLanes(track.features, row);
  const laneCount = lanes.reduce((m, f) => Math.max(m, f.lane + 1), 0);
  const cuts = cutsInRow(track.features, row);
  const aas = track.kind === "dna" ? translateRow(track.sequence, track.translation, row) : [];
  const ticks: number[] = [];
  for (let p = Math.ceil((row.start + 1) / 10) * 10; p <= row.end; p += 10) ticks.push(p);
  return (
    <div className="tp-seq-row" data-row-start={row.start} data-row-end={row.end}>
      <div className="tp-seq-num num">{row.start + 1}</div>
      <div className="tp-seq-body" style={{ width: `${row.end - row.start}ch` }}>
        <div className="tp-seq-ruler">
          {ticks.map((t) => (
            <span key={t} className="tp-seq-tick" style={{ left: `${t - 1 - row.start}ch` }}>
              <span className="num">{t}</span>
            </span>
          ))}
        </div>
        <div className="tp-seq-strand">{seq}</div>
        {track.kind === "dna" && (
          <div className="tp-seq-strand tp-seq-strand--bottom" aria-hidden="true">
            {complement(seq)}
          </div>
        )}
        {aas.length > 0 && (
          <div className="tp-seq-aa">
            {aas.map((a) => (
              <span key={a.center} className={`tp-seq-aa-cell ${a.aa === "*" ? "is-stop" : ""}`} style={{ left: `${a.center - row.start}ch` }} title={`${a.aa}${a.index}`}>
                <span>{a.aa}</span>
              </span>
            ))}
          </div>
        )}
        {cuts.map((c) => (
          <span key={c} className="tp-seq-cut" style={{ left: `${c - row.start}ch` }} aria-label={`Cut before base ${c + 1}`} />
        ))}
        {laneCount > 0 && (
          <div className="tp-seq-lanes" style={{ height: `${laneCount * 18}px` }}>
            {lanes.map((f) => (
              <span
                key={`${f.id}-${row.start}`}
                className={`tp-feat tp-feat--${f.kind} ${f.strand === 1 ? "is-fwd" : f.strand === -1 ? "is-rev" : ""}`}
                style={{ left: `${f.clippedStart - row.start}ch`, width: `${f.clippedEnd - f.clippedStart}ch`, top: `${f.lane * 18}px` }}
                title={f.label}
              >
                <span className="tp-feat-label">{f.clippedEnd - f.clippedStart >= f.label.length + 2 ? f.label : ""}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function SequenceView({ track }: { track: SequenceTrack }) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = useElementWidth(wrap);
  const perRow = basesPerRow(width);
  const rows = useMemo(() => wrapRows(track.sequence.length, perRow), [track.sequence.length, perRow]);
  return (
    <div className={`tp-seq tp-seq--${track.kind}`} ref={wrap}>
      {rows.map((row) => (
        <SequenceRow key={row.start} track={track} row={row} />
      ))}
    </div>
  );
}
