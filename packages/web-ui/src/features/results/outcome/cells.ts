export interface Cell {
  ref: string;
  base: string;
  kind: "match" | "sub" | "del";
  inserted: string; // bases inserted after this reference base
}

/**
 * Collapses a pairwise alignment into reference-column cells; inserted bases attach to the
 * preceding cell. Bases inserted before the first reference base are returned as `lead`.
 */
export function toCells(reference: string, aligned: string): Cell[] & { lead?: string } {
  const cells: Cell[] & { lead?: string } = [];
  let lead = "";
  for (let i = 0; i < reference.length; i++) {
    const r = reference[i];
    const a = aligned[i] ?? "-";
    if (r === "-") {
      if (cells.length > 0) cells[cells.length - 1].inserted += a;
      else lead += a;
      continue;
    }
    cells.push({ ref: r, base: a, kind: a === "-" ? "del" : a === r ? "match" : "sub", inserted: "" });
  }
  if (lead) cells.lead = lead;
  return cells;
}

/** One cell of an allele row: a reference position, or a base inserted after one. */
export interface DisplayCell {
  base: string;
  kind: "match" | "sub" | "del" | "ins";
  /** Reference position this cell is, or follows when it is an inserted base (-1: before the first). */
  refIndex: number;
  isRef: boolean;
}

export interface AlignedRow {
  reference_sequence: string;
  aligned_sequence: string;
}

/**
 * Lays out one allele: each reference position in turn, with any inserted bases placed after
 * the position they follow. An insertion therefore pushes the rest of its own read to the
 * right; the reference and the other alleles are not changed.
 */
export function alleleCells(row: AlignedRow): DisplayCell[] {
  const cells = toCells(row.reference_sequence, row.aligned_sequence);
  const inserted = (bases: string, refIndex: number): DisplayCell[] =>
    [...bases].map((base) => ({ base, kind: "ins", refIndex, isRef: false }));
  return [
    ...inserted(cells.lead ?? "", -1),
    ...cells.flatMap((c, i) => [
      { base: c.kind === "del" ? "–" : c.base, kind: c.kind, refIndex: i, isRef: true } as DisplayCell,
      ...inserted(c.inserted, i),
    ]),
  ];
}

/**
 * Index of the cell the cut line sits before: the cell after reference position `cutCol - 1`,
 * so a base inserted at the cut shows on the right of the line.
 */
export function cutColumn(cells: DisplayCell[], cutCol: number): number {
  if (cutCol <= 0) return 0;
  const i = cells.findIndex((c) => c.isRef && c.refIndex === cutCol - 1);
  return i < 0 ? -1 : i + 1;
}
