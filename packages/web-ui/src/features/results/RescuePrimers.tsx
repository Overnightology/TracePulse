import { useState } from "react";
import { LADDER_100BP, migration, simulateAgaroseGel, type GelBand } from "../../../../annotation/src/gel";
import { api } from "../../api/client";
import type { PrimerPair, PrimerTemplate, RecordSample } from "../../api/types";
import { Button } from "../../design/components/Button";
import { HelpTip } from "../../design/components/HelpTip";
import { useCopyFeedback } from "../../lib/useCopy";

const GEL_H = 244;      // includes the row under the gel for the lane axis title
const LANE_W = 56;
const TOP = 16;
const GEL_BOTTOM = 220; // where the gel image stops and the axis titles begin
const AXIS_X = 40;      // the size axis sits here, left of the lanes

function Lane({ x, bands, label }: { x: number; bands: GelBand[]; label: string }) {
  return (
    <g>
      <text x={x + LANE_W / 2} y={10} className="tp-gel-label" textAnchor="middle">
        {label}
      </text>
      {bands.map((b) => (
        <rect
          key={b.size_bp}
          x={x + 8}
          y={TOP + migration(b.size_bp) * (GEL_BOTTOM - TOP - 8)}
          width={LANE_W - 16}
          height={4}
          rx={1}
          className="tp-gel-band"
          style={{ opacity: 0.35 + 0.65 * b.fraction }}
        >
          <title>{`${b.size_bp} bp · ${b.label} · ${Math.round(b.fraction * 100)}%`}</title>
        </rect>
      ))}
    </g>
  );
}

export function VirtualGel({ productSize, sample }: { productSize: number; sample: RecordSample }) {
  const ladder = LADDER_100BP.map((size) => ({ size_bp: size, fraction: 0.4, label: `${size} bp` }));
  const lanes = [
    { label: "Ladder", bands: ladder },
    { label: "WT", bands: simulateAgaroseGel(productSize, { "0": 1 }) },
    { label: "Sample", bands: simulateAgaroseGel(productSize, sample.indel_distribution) },
  ];
  const width = AXIS_X + 4 + lanes.length * LANE_W;
  return (
    <svg className="tp-gel" viewBox={`0 0 ${width} ${GEL_H}`} width={width} height={GEL_H} role="img" aria-label="Virtual agarose gel">
      <rect x={AXIS_X} y={TOP - 4} width={lanes.length * LANE_W} height={GEL_BOTTOM - TOP + 4} rx={4} className="tp-gel-bg" />
      {[100, 300, 500, 1000].map((size) => (
        <text key={size} x={AXIS_X - 4} y={TOP + migration(size) * (GEL_BOTTOM - TOP - 8) + 4} className="tp-gel-label" textAnchor="end">
          {size}
        </text>
      ))}
      {lanes.map((lane, i) => (
        <Lane key={lane.label} x={AXIS_X + i * LANE_W} bands={lane.bands} label={lane.label} />
      ))}
      <line x1={AXIS_X} x2={AXIS_X} y1={TOP - 4} y2={GEL_BOTTOM} className="tp-axis-line" />
      <line x1={AXIS_X} x2={width - 4} y1={GEL_BOTTOM} y2={GEL_BOTTOM} className="tp-axis-line" />
      <text x={AXIS_X + (lanes.length * LANE_W) / 2} y={GEL_H - 4} textAnchor="middle" className="tp-axis-title">
        Lane
      </text>
      <text transform={`translate(11 ${(TOP + GEL_BOTTOM) / 2}) rotate(-90)`} textAnchor="middle" className="tp-axis-title">
        Fragment size (bp)
      </text>
    </svg>
  );
}

export function RescuePrimers({ recordId, sample }: { recordId: string; sample: RecordSample }) {
  const [pairs, setPairs] = useState<PrimerPair[] | null>(null);
  const [template, setTemplate] = useState<PrimerTemplate | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { copied, copy } = useCopyFeedback();

  const design = () => {
    setLoading(true);
    setError(null);
    api.getPrimers(recordId).then(
      (r) => {
        setPairs(r.primer_pairs);
        setTemplate(r.template);
        setSelected(0);
        setLoading(false);
      },
      (e: Error) => {
        setError(e.message);
        setLoading(false);
      }
    );
  };

  if (!pairs) {
    return (
      <div className="tp-row">
        <Button onClick={design} disabled={loading}>
          {loading ? "Designing…" : "Design primers"}
        </Button>
        {error && <p className="tp-error">{error}</p>}
      </div>
    );
  }
  const pair = pairs[selected];
  const orderText = `Forward\t${pair.forward.sequence}\nReverse\t${pair.reverse.sequence}`;

  return (
    <div className="tp-primers">
      {template && (
        <p className="tp-note">
          {template.source === "genomic"
            ? <>Designed on the genomic region, {template.name} ({template.length} bp); see Sequence › Genomic region.</>
            : <>Designed on the {template.name.replace(/^Reference read/, "reference read")} ({template.length} bp).{template.note && <> {template.note.replace(/\.$/, "")}.</>}</>}
        </p>
      )}
      <div className="tp-row" style={{ marginBottom: "var(--s2)", justifyContent: "space-between", alignItems: "center" }}>
        <span className="tp-muted" style={{ fontSize: "var(--fs-xs)" }}>
          Pair {selected + 1} of {pairs.length} selected
        </span>
        <Button size="sm" onClick={() => copy(orderText)}>
          {copied ? "Copied!" : "Copy pair for ordering"}
        </Button>
      </div>
      <table className="tp-table tp-table--compact">
        <thead>
          <tr>
            <th />
            <th>Forward</th>
            <th>Reverse</th>
            <th className="num">Tm</th>
            <th className="num">Product</th>
            <th className="num">
              Cut offset <HelpTip topic="cutOffset" />
            </th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((p, i) => (
            <tr key={i}>
              <td>
                <input type="radio" name="primer-pair" checked={i === selected} onChange={() => setSelected(i)} aria-label={`Pair ${i + 1}`} />
              </td>
              <td className="mono">{p.forward.sequence}</td>
              <td className="mono">{p.reverse.sequence}</td>
              <td className="num">
                {p.forward.tm.toFixed(1)} / {p.reverse.tm.toFixed(1)}
              </td>
              <td className="num">{p.product_size} bp</td>
              <td className="num">
                {p.cut_distance_forward} / {p.cut_distance_reverse}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 className="tp-subhead">
        Expected gel <HelpTip topic="gel" />
      </h3>
      <VirtualGel productSize={pair.product_size} sample={sample} />
    </div>
  );
}
