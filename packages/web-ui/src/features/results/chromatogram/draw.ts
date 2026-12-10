import type { Nucleotide, ViewerTrace } from "../../../api/types";
import { FONT_MONO, PALETTE, withAlpha } from "../../../design/palette";
import { cutPoint, pointRange } from "./geometry";

const BASES: Nucleotide[] = ["A", "C", "G", "T"];
const COLORS: Record<string, string> = PALETTE.nt;

/**
 * Text and axis colours per theme. Exports always draw "light", onto white; on screen the canvas
 * follows the app, as its --text and --text-3 do (tokens.css).
 */
const INK = {
  light: { ink: PALETTE.ink, muted: PALETTE.muted },
  dark: { ink: "#f1f5f9", muted: "#94a3b8" },
} as const;

/** The part of the canvas API the chromatogram draws with; SvgCanvas records the same calls as SVG. */
export type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | "fillStyle" | "strokeStyle" | "lineWidth" | "lineJoin" | "lineCap" | "font" | "textAlign" | "textBaseline"
  | "fillRect" | "beginPath" | "moveTo" | "lineTo" | "quadraticCurveTo" | "stroke" | "fillText" | "measureText"
  | "save" | "restore" | "translate" | "rotate" | "setLineDash"
>;

export interface ChromatogramView {
  trace: ViewerTrace;
  startBase: number;
  endBase: number;
  cutBase: number | null;
  highlight: [number, number] | null;
  diffRefTrace?: ViewerTrace | null;
  diffOffset?: number;
  activeChannels?: Partial<Record<Nucleotide, boolean>>;
}

/** 170 for the trace, and a row beneath it for the axis titles. */
export const CHROM_HEIGHT = 188;

/** Draws one chromatogram track, width by CHROM_HEIGHT, from (0, 0). */
export function drawChromatogram(
  ctx: Ctx2D,
  view: ChromatogramView,
  width: number,
  height = CHROM_HEIGHT,
  theme: keyof typeof INK = "light"
): void {
  const { ink, muted } = INK[theme];
  const { trace, startBase, endBase, cutBase, highlight, diffRefTrace, diffOffset, activeChannels } = view;
  const [x0, x1] = pointRange(trace, startBase, endBase);
  const span = Math.max(1, x1 - x0);
  // Inset so the first and last base calls fit inside the frame, and enough on the left
  // for the signal axis and its title
  const pad = 8;
  const axisX = 22;
  const X = (pt: number) => axisX + pad + ((pt - x0) / span) * (width - axisX - 2 * pad);
  // SnapGene-style layout: position ruler, base calls, then the traces
  const rulerY = 9;
  const callY = 25;
  const top = 36;
  const bottom = height - 21; // the axis titles sit below this

  // Signal per channel over [x0, x1]; with diffRefTrace, the aligned reference is subtracted
  const values = signalWindow(trace, x0, x1, diffRefTrace ?? null, diffOffset ?? 0, cutBase);
  // Keep the unsubtracted scale so the remaining signal reads against the original peaks
  let max = 1;
  for (const b of BASES) for (let i = x0; i <= x1; i++) max = Math.max(max, trace.channels[b][i] ?? 0);
  const Y = (v: number) => bottom - (v / max) * (bottom - top);
  if (highlight) {
    const [hs, he] = pointRange(trace, highlight[0], highlight[1]);
    ctx.fillStyle = withAlpha(PALETTE.accent, 0.07);
    ctx.fillRect(X(hs), 0, X(he) - X(hs), height);
  }

  const first = Math.max(0, startBase);
  const last = Math.min(endBase, trace.peak_locations.length);
  const peaks = trace.peak_locations;
  const pitch = last - first > 1 ? (X(peaks[last - 1]) - X(peaks[first])) / (last - first - 1) : width;
  // x and y axes, in the text colour so they read as axes rather than as gridlines
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(axisX + 0.5, top);
  ctx.lineTo(axisX + 0.5, bottom + 0.5);
  ctx.lineTo(width, bottom + 0.5);
  ctx.stroke();

  // Smooth traces: quadratic curves through the midpoints between samples
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const b of BASES) {
    if (activeChannels && activeChannels[b] === false) continue;
    const v = values[b];
    ctx.strokeStyle = COLORS[b];
    ctx.beginPath();
    ctx.moveTo(X(x0), Y(v[0]));
    for (let i = x0 + 1; i < x1; i++) {
      const j = i - x0;
      ctx.quadraticCurveTo(X(i), Y(v[j]), (X(i) + X(i + 1)) / 2, (Y(v[j]) + Y(v[j + 1])) / 2);
    }
    ctx.lineTo(X(x1), Y(v[x1 - x0]));
    ctx.stroke();
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  // Base calls, dropped to fit when the peaks are too tight to read
  if (pitch >= 6) {
    ctx.font = `600 ${pitch >= 12 ? 13 : 10}px ${FONT_MONO}`;
    for (let i = first; i < last; i++) {
      if (peaks[i] < x0 || peaks[i] > x1) continue; // peak falls outside the drawn window
      const call = trace.base_calls[i] ?? "N";
      // Low-quality calls (Phred < 20) are drawn faded
      const color = COLORS[call] ?? PALETTE.nt.N;
      ctx.fillStyle = (trace.phred_scores?.[i] ?? 40) < 20 ? withAlpha(color, 0.4) : color;
      ctx.fillText(call, X(peaks[i]), callY);
    }
  }
  // Position ruler every 10 bases (1-based), with a tick down to the call row
  ctx.font = `400 10px ${FONT_MONO}`;
  ctx.fillStyle = muted;
  ctx.strokeStyle = muted;
  ctx.lineWidth = 1;
  const every = pitch >= 5 ? 10 : pitch >= 2 ? 50 : 100;
  for (let i = first; i < last; i++) {
    if ((i + 1) % every !== 0) continue;
    const x = Math.round(X(peaks[i])) + 0.5;
    const label = String(i + 1);
    const half = ctx.measureText(label).width / 2;
    ctx.fillText(label, Math.min(width - half, Math.max(half, x)), rulerY);
    ctx.beginPath();
    ctx.moveTo(x, rulerY + 2);
    ctx.lineTo(x, rulerY + 5);
    ctx.stroke();
  }

  // What the two axes are. The position numbers run along the ruler at the top, in the
  // way a chromatogram is normally read, so the x title names them rather than repeating.
  ctx.font = `400 10px ${FONT_MONO}`;
  ctx.fillStyle = ink;
  ctx.textAlign = "center";
  ctx.fillText("Base position (numbered above)", axisX + (width - axisX) / 2, height - 7);
  ctx.save();
  ctx.translate(9, top + (bottom - top) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText("Signal", 0, 0);
  ctx.restore();

  const cp = cutBase === null ? null : cutPoint(trace, cutBase);
  if (cp !== null && cp >= x0 && cp <= x1) {
    ctx.strokeStyle = ink;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(X(cp), callY + 4);
    ctx.lineTo(X(cp), height);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function signalWindow(
  trace: ViewerTrace,
  x0: number,
  x1: number,
  ref: ViewerTrace | null,
  offset: number,
  cutBase: number | null,
): Record<Nucleotide, number[]> {
  const out = {} as Record<Nucleotide, number[]>;
  for (const b of BASES) {
    out[b] = [];
    for (let i = x0; i <= x1; i++) out[b].push(trace.channels[b][i] ?? 0);
  }
  if (!ref) return out;

  // Map each sample point to the reference point at the same fraction between the matching base calls
  const peaks = trace.peak_locations;
  const refIdx: (number | null)[] = [];
  let k = 0;
  for (let i = x0; i <= x1; i++) {
    while (k < peaks.length - 2 && peaks[k + 1] <= i) k++;
    const r = k - offset;
    if (peaks.length < 2 || r < 0 || r >= ref.peak_locations.length - 1) {
      refIdx.push(null);
      continue;
    }
    const f = (i - peaks[k]) / Math.max(1, peaks[k + 1] - peaks[k]);
    const rp0 = ref.peak_locations[r];
    refIdx.push(Math.round(rp0 + f * (ref.peak_locations[r + 1] - rp0)));
  }

  const scale = channelScales(trace, ref, offset, cutBase);
  for (const b of BASES) {
    out[b] = out[b].map((v, j) => {
      const ri = refIdx[j];
      return ri === null ? v : Math.max(0, v - scale[b] * (ref.channels[b][ri] ?? 0));
    });
  }
  return out;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Per-dye scale from reference to sample, measured on the called peaks just upstream of the
 * cut, where both reads carry the same sequence. Dye intensities differ between runs, and the
 * mixed signal past the cut would bias any scale measured there.
 */
function channelScales(trace: ViewerTrace, ref: ViewerTrace, offset: number, cutBase: number | null): Record<Nucleotide, number> {
  const end = (cutBase ?? trace.peak_locations.length) - 3;
  const ratios: Record<Nucleotide, number[]> = { A: [], C: [], G: [], T: [] };
  for (let i = Math.max(0, end - 40); i < end; i++) {
    const b = trace.base_calls[i] as Nucleotide;
    const r = i - offset;
    if (!BASES.includes(b) || r < 0 || r >= ref.peak_locations.length || ref.base_calls[r] !== b) continue;
    const refPeak = ref.channels[b][ref.peak_locations[r]] ?? 0;
    if (refPeak > 0) ratios[b].push((trace.channels[b][trace.peak_locations[i]] ?? 0) / refPeak);
  }
  const overall = median(BASES.flatMap((b) => ratios[b])) ?? 1;
  return { A: median(ratios.A) ?? overall, C: median(ratios.C) ?? overall, G: median(ratios.G) ?? overall, T: median(ratios.T) ?? overall };
}
