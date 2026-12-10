import type { SequenceFeature } from "../../api/types";

export interface Row {
  start: number;
  end: number;
}

export interface LanedFeature extends SequenceFeature {
  lane: number;
  clippedStart: number;
  clippedEnd: number;
}

export interface AaCell {
  aa: string;
  center: number;
  index: number;
}

const ORDER = "TCAG";
const AAS = "FFLLSSSSYY**CC*WLLLLPPPPHHQQRRRRIIIMTTTTNNKKSSRRVVVVAAAADDEEGGGG";
const CODON: Record<string, string> = {};
{
  let i = 0;
  for (const a of ORDER) for (const b of ORDER) for (const c of ORDER) CODON[a + b + c] = AAS[i++];
}
const COMPLEMENT: Record<string, string> = { A: "T", C: "G", G: "C", T: "A", a: "t", c: "g", g: "c", t: "a" };

export function wrapRows(length: number, perRow: number): Row[] {
  const rows: Row[] = [];
  for (let s = 0; s < length; s += perRow) rows.push({ start: s, end: Math.min(length, s + perRow) });
  return rows;
}

/** Bases per row, a multiple of 10 between 30 and 150, for a container width in px. */
export function basesPerRow(widthPx: number, charPx = 7.8, gutterPx = 72): number {
  const n = Math.floor((widthPx - gutterPx) / charPx / 10) * 10;
  return Math.max(30, Math.min(150, n));
}

export function assignLanes(features: SequenceFeature[], row: Row): LanedFeature[] {
  const inRow = features
    .filter((f) => f.kind !== "cut" && f.end > row.start && f.start < row.end)
    .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const laneEnds: number[] = [];
  return inRow.map((f) => {
    const clippedStart = Math.max(f.start, row.start);
    const clippedEnd = Math.min(f.end, row.end);
    let lane = laneEnds.findIndex((end) => end <= clippedStart);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(clippedEnd);
    } else {
      laneEnds[lane] = clippedEnd;
    }
    return { ...f, lane, clippedStart, clippedEnd };
  });
}

export function cutsInRow(features: SequenceFeature[], row: Row): number[] {
  return features.filter((f) => f.kind === "cut" && f.start >= row.start && f.start <= row.end).map((f) => f.start);
}

export function complement(seq: string): string {
  return seq.split("").map((c) => COMPLEMENT[c] ?? c).join("");
}

export function translateRow(sequence: string, translation: { start: number; end: number } | null, row: Row): AaCell[] {
  if (!translation) return [];
  const out: AaCell[] = [];
  for (let c = translation.start; c + 3 <= translation.end; c += 3) {
    const center = c + 1;
    if (center < row.start || center >= row.end) continue;
    out.push({ aa: CODON[sequence.slice(c, c + 3).toUpperCase()] ?? "X", center, index: (c - translation.start) / 3 + 1 });
  }
  return out;
}
