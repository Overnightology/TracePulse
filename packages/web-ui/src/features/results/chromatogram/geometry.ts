import type { ViewerTrace } from "../../../api/types";

/** Sample-point interval [left, right] covering bases [startBase, endBase). */
export function pointRange(trace: ViewerTrace, startBase: number, endBase: number): [number, number] {
  const p = trace.peak_locations;
  const n = p.length;
  const s = Math.max(0, Math.min(n - 1, startBase));
  const e = Math.max(s, Math.min(n - 1, endBase - 1));
  const left = s > 0 ? (p[s - 1] + p[s]) / 2 : Math.max(0, p[s] - 6);
  const right = e < n - 1 ? (p[e] + p[e + 1]) / 2 : Math.min(trace.length - 1, p[e] + 6);
  return [Math.floor(left), Math.ceil(right)];
}

/** Sample point between the last base before the cut and the first base after it. */
export function cutPoint(trace: ViewerTrace, cutBase: number): number | null {
  const p = trace.peak_locations;
  if (cutBase <= 0 || cutBase >= p.length) return null;
  return (p[cutBase - 1] + p[cutBase]) / 2;
}
