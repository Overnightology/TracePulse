import type { BaseEditResult } from "../../../api/types";
import { HelpTip } from "../../../design/components/HelpTip";
import { ntClass, pct } from "../../../lib/format";

const BASES = ["A", "C", "G", "T"] as const;

export function NucleotideQuilt({ result }: { result: BaseEditResult }) {
  const positions = result.positions;
  return (
    <div className="tp-quilt-wrap">
      <table className="tp-quilt" aria-label="Nucleotide percentages">
        <thead>
          <tr>
            <th scope="col" className="tp-quilt-corner">Position</th>
            {positions.map((p) => (
              <th key={p.protospacer_position} scope="col" className={`num ${p.in_window ? "in-window" : ""}`}>
                {p.protospacer_position}
              </th>
            ))}
          </tr>
          <tr>
            <th scope="row">Reference</th>
            {positions.map((p) => (
              <td key={p.protospacer_position} className={`tp-quilt-ref mono tp-nt--${ntClass(p.reference_base)}`}>
                {p.reference_base}
              </td>
            ))}
          </tr>
        </thead>
        <tbody>
          {BASES.map((b) => (
            <tr key={b}>
              <th scope="row" className={`mono tp-nt--${b.toLowerCase()}`}>{b}</th>
              {positions.map((p) => {
                const f = p.fractions[b] ?? 0;
                return (
                  <td
                    key={p.protospacer_position}
                    className={`tp-quilt-cell num ${p.is_source_base && p.in_window ? "is-target" : ""}`}
                    style={{
                      background: `color-mix(in srgb, var(--nt-${b.toLowerCase()}) ${Math.round(f * 85)}%, var(--surface))`,
                      // Zeros stay readable but recede, so the real signal stands out
                      color: f > 0.55 ? "var(--on-ink)" : Math.round(f * 100) === 0 ? "var(--text-3)" : "var(--text)",
                    }}
                  >
                    {Math.round(f * 100)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Not the table's conversion, which drops the other dyes and corrects against the control */}
      <p className="tp-note">Share of all four signals, not corrected for the control</p>
    </div>
  );
}

export function BaseEditTable({ result }: { result: BaseEditResult }) {
  const rows = result.positions.filter((p) => p.is_source_base);
  return (
    <table className="tp-table tp-table--compact">
      <thead>
        <tr>
          <th>Position</th>
          <th>Base</th>
          <th>
            Converted vs control <HelpTip topic="convertedVsControl" />
          </th>
          <th>Window</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.protospacer_position}>
            <td>{p.protospacer_position}</td>
            <td className="mono">{p.reference_base}</td>
            <td>{pct(p.converted_fraction)}</td>
            <td>{p.in_window ? "Inside" : "Outside"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
