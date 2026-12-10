import { pct } from "../../../lib/format";

/**
 * The allele a donor or a pegRNA wrote, on its own.
 *
 * Such an allele rewrites bases without changing length, so it has no place on an axis of
 * indel sizes. It is plotted here instead, to the left of the indel figure, on the same
 * fixed 0 to 100 percent axis.
 *
 * The 128 unit width is one fifth of the indel figure's 640, matching the 1:5 columns the
 * two sit in, so both scale by the same factor and a bar in one is the same height as a
 * bar in the other.
 */
export function EditFractionPlot({ label, value }: { label: string; value: number }) {
  const W = 128;
  const H = 210;
  const pad = { l: 48, r: 8, t: 12, b: 46 };
  const bw = W - pad.l - pad.r;
  const top = 1;
  const y = (v: number) => H - pad.b - (H - pad.t - pad.b) * (v / top);
  return (
    <figure className="tp-figure">
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-hist" role="img" aria-label={`${label} ${pct(value)}`}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(f * top)} y2={y(f * top)} className="tp-grid-line" />
            <text x={pad.l - 6} y={y(f * top) + 4} textAnchor="end" className="tp-axis">
              {Math.round(f * top * 100)}%
            </text>
          </g>
        ))}
        <rect
          data-testid="edit-fraction-bar"
          x={pad.l + 2}
          width={bw - 4}
          y={y(value)}
          height={Math.max(0, H - pad.b - y(value))}
          className="tp-hist-bar is-edit"
        >
          <title>{`${label}: ${pct(value)}`}</title>
        </rect>
        <text x={pad.l + bw / 2} y={H - pad.b + 14} textAnchor="middle" className="tp-axis">
          {label}
        </text>
        <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="tp-axis-line" />
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="tp-axis-line" />
        <text x={pad.l + bw / 2} y={H - 6} textAnchor="middle" className="tp-axis-title">
          Intended edit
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
        <span><span className="tp-key is-edit" />{pct(value)}</span>
      </figcaption>
    </figure>
  );
}
