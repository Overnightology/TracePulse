import type { MouseEvent } from "react";
import type { SequenceTrack } from "../../api/types";
import { assignLanes, cutsInRow } from "./layout";

export function LinearMap({ track, onJump }: { track: SequenceTrack; onJump: (position: number) => void }) {
  const length = Math.max(1, track.sequence.length);
  const W = 1000;
  const lanes = assignLanes(track.features, { start: 0, end: length });
  const laneCount = lanes.reduce((m, f) => Math.max(m, f.lane + 1), 0);
  const H = 22 + laneCount * 12;
  const x = (p: number) => (p / length) * W;
  const click = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onJump(Math.floor(((e.clientX - r.left) / Math.max(1, r.width)) * length));
  };
  return (
    <div className="tp-map-wrap">
      <svg className="tp-map" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${track.name} map`} onClick={click}>
        <line x1={0} x2={W} y1={10} y2={10} className="tp-map-axis" />
        {lanes.map((f) => (
          <rect key={f.id} x={x(f.start)} width={Math.max(2, x(f.end) - x(f.start))} y={18 + f.lane * 12} height={8} className={`tp-map-feat tp-map-feat--${f.kind}`}>
            <title>{f.label}</title>
          </rect>
        ))}
        {cutsInRow(track.features, { start: 0, end: length }).map((c) => (
          <line key={c} x1={x(c)} x2={x(c)} y1={2} y2={H} className="tp-map-cut" />
        ))}
      </svg>
      <div className="tp-map-scale num">
        <span>1</span>
        <span className="tp-map-axis-title">{track.kind === "protein" ? "Amino acid position" : "Base position"}</span>
        <span>{length}</span>
      </div>
    </div>
  );
}
