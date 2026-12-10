import type { CSSProperties } from "react";
import type { AlleleRow } from "../../../api/types";
import { ntClass, pct, shiftLabel } from "../../../lib/format";
import { alleleCells, cutColumn, toCells, type DisplayCell } from "./cells";

function ntClassName(c: DisplayCell, cut: boolean): string {
  return [
    "tp-nt",
    c.kind === "del" ? "tp-nt--gap" : `tp-nt--${ntClass(c.base)}`,
    c.kind === "sub" ? "is-sub" : "",
    c.kind === "ins" ? "is-ins" : "",
    cut ? "is-cut" : "",
  ].join(" ");
}

export function AlleleTable({ alleles, cutIndex }: { alleles: AlleleRow[]; cutIndex: number }) {
  const rows = alleles.filter((a) => a.category !== "OTHER");
  const other = alleles.find((a) => a.category === "OTHER");
  if (rows.length === 0) return <p className="tp-muted">No alleles above 1%</p>;
  const reference = toCells(rows[0].reference_sequence, rows[0].reference_sequence).map((c) => c.ref);
  const cutCol = cutIndex - rows[0].window_start;
  return (
    <figure className="tp-figure">
    {/* Every sequence is cut to the reference's width, so a read pushed right by an
        insertion does not push its share column out of line */}
    <div className="tp-alleles" role="table" aria-label="Allele table" style={{ "--cols": reference.length } as CSSProperties}>
      <div className="tp-alleles-row tp-alleles-row--ref" role="row">
        <span className="tp-alleles-label" role="cell">Reference</span>
        <span className="tp-alleles-seq mono" role="cell">
          {reference.map((b, i) => (
            <span key={i} className={`tp-nt tp-nt--${ntClass(b)} ${i === cutCol ? "is-cut" : ""}`}>{b}</span>
          ))}
        </span>
        <span className="tp-alleles-pct" role="cell" />
      </div>
      {rows.map((a, r) => {
        // An insertion pushes the rest of this read one cell per inserted base
        const cells = alleleCells(a);
        const cut = cutColumn(cells, cutCol);
        return (
        <div key={r} className="tp-alleles-row" role="row" data-testid="allele-row">
          <span className="tp-alleles-label" role="cell">{shiftLabel(a.label)}</span>
          <span className="tp-alleles-seq mono" role="cell">
            {cells.map((c, i) => (
              <span key={i} className={ntClassName(c, i === cut)} title={c.kind === "ins" ? `Inserted ${c.base}` : undefined}>
                {c.base}
              </span>
            ))}
          </span>
          <span className="tp-alleles-pct num" role="cell">
            <span className="tp-bar"><span style={{ width: `${Math.max(1, a.frequency * 100)}%` }} /></span>
            {pct(a.frequency)}
          </span>
        </div>
        );
      })}
      {other && (
        <div className="tp-alleles-row tp-alleles-row--other" role="row">
          <span className="tp-alleles-label" role="cell">Other</span>
          <span className="tp-alleles-seq tp-muted" role="cell">Alleles under 1%</span>
          <span className="tp-alleles-pct num" role="cell">{pct(other.frequency)}</span>
        </div>
      )}
    </div>
      <figcaption className="tp-legend tp-legend--alleles">
        <span><span className="tp-nt tp-key-cut tp-key-nt" aria-hidden="true" />Cut site</span>
        <span><span className="tp-nt tp-nt--gap tp-key-nt">–</span>Deleted base</span>
        <span><span className="tp-nt tp-nt--a is-sub tp-key-nt">A</span>Substitution</span>
        <span><span className="tp-nt tp-nt--a is-ins tp-key-nt">A</span>Inserted base</span>
      </figcaption>
    </figure>
  );
}
