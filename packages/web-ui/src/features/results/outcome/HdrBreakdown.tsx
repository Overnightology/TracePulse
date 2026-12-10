import type { HdrResult } from "../../../api/types";
import { pct } from "../../../lib/format";

export function HdrBreakdown({ hdr, label = "HDR" }: { hdr: HdrResult; label?: string }) {
  const parts = [
    { key: "hdr", label, value: hdr.hdr_fraction },
    { key: "wt", label: "Unedited", value: hdr.wt_fraction },
    { key: "indel", label: "Indels", value: hdr.indel_fraction },
  ];
  return (
    <div className="tp-hdr">
      <div className="tp-stack" role="img" aria-label={parts.map((p) => `${p.label} ${pct(p.value)}`).join(", ")}>
        {parts.map((p) => (
          <span key={p.key} className={`tp-stack-seg is-${p.key}`} style={{ width: `${p.value * 100}%` }} />
        ))}
      </div>
      <ul className="tp-stack-legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span className={`tp-key is-${p.key}`} />
            {p.label}
            <span className="num">{pct(p.value)}</span>
          </li>
        ))}
      </ul>
      <h3 className="tp-subhead">Intended edits</h3>
      <ul className="tp-list mono">
        {hdr.design.intended_edits.map((e, i) => (
          <li key={i}>
            {e.ref.length === 1 && e.alt.length === 1
              ? `Base ${e.reference_index + 1} ${e.ref}>${e.alt}`
              : e.alt.length === 0
                ? `Base ${e.reference_index + 1} del ${e.ref}`
                : `Base ${e.reference_index + 1} ${e.ref ? `${e.ref}>` : "ins "}${e.alt}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
