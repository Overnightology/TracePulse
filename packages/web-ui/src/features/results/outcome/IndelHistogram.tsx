import { pct } from "../../../lib/format";

/**
 * Indel sizes.
 *
 * An allele written by a donor or a pegRNA rewrites bases without changing length, so it
 * has no size to be drawn at and is not in this distribution. It is plotted on its own,
 * beside this figure, by EditFractionPlot.
 *
 * The axis runs to the tallest bar, rounded up to a top whose halfway mark is a whole
 * percentage, so the bars fill the frame. The top is labelled, so compare samples by the
 * axis rather than by bar height.
 */

// Axis tops to round up to; each one's half is a whole percentage
const TOPS = [0.02, 0.04, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1];

export function axisTop(values: number[]): number {
  const tallest = Math.max(0, ...values);
  if (tallest <= 0) return 1;
  return TOPS.find((t) => t >= tallest - 1e-9) ?? 1;
}

export function IndelHistogram({
  distribution,
  range = [-15, 10],
  top: propTop,
}: {
  distribution: Record<string, number>;
  range?: [number, number];
  top?: number;
}) {
  const shifts = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i);
  const values = shifts.map((k) => distribution[k > 0 ? `+${k}` : String(k)] ?? 0);
  const max = propTop ?? axisTop(values);
  const W = 640;
  const H = 210;
  const pad = { l: 48, r: 8, t: 12, b: 46 };
  const bw = (W - pad.l - pad.r) / shifts.length;
  const y = (v: number) => H - pad.b - (H - pad.t - pad.b) * (v / max);
  return (
    <figure className="tp-figure">
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-hist" role="img" aria-label="Indel size distribution">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(f * max)} y2={y(f * max)} className="tp-grid-line" />
            <text x={pad.l - 6} y={y(f * max) + 4} textAnchor="end" className="tp-axis">
              {Math.round(f * max * 100)}%
            </text>
          </g>
        ))}
        {shifts.map((k, i) => {
          const v = values[i];
          const cls = k === 0 ? "is-wt" : k % 3 !== 0 ? "is-fs" : "is-if";
          return (
            <rect key={k} data-testid="indel-bar" x={pad.l + i * bw + 2} width={bw - 4} y={y(v)} height={Math.max(0, H - pad.b - y(v))} className={`tp-hist-bar ${cls}`}>
              <title>{`${k > 0 ? "+" : ""}${k}: ${pct(v)}`}</title>
            </rect>
          );
        })}
        {shifts
          .filter((k) => k % 5 === 0)
          .map((k) => (
            <text key={k} x={pad.l + (k - range[0] + 0.5) * bw} y={H - pad.b + 14} textAnchor="middle" className="tp-axis">
              {k > 0 ? `+${k}` : k}
            </text>
          ))}
        <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="tp-axis-line" />
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="tp-axis-line" />
        <text x={pad.l + (W - pad.l - pad.r) / 2} y={H - 6} textAnchor="middle" className="tp-axis-title">
          Indel size (nt)
        </text>
        <text
          transform={`translate(11 ${pad.t + (H - pad.t - pad.b) / 2}) rotate(-90)`}
          textAnchor="middle"
          className="tp-axis-title"
        >
          Share of reads
        </text>
      </svg>
      <figcaption className="tp-legend">
        <span><span className="tp-key is-fs" />Frameshift</span>
        <span><span className="tp-key is-if" />In-frame</span>
        <span><span className="tp-key is-wt" />Unedited</span>
      </figcaption>
    </figure>
  );
}
