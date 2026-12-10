import { FONT_MONO, STAGE, type Stage } from "../../design/palette";

/**
 * The masthead logo: a four-colour Sanger trace glides slowly across the stage, drawn like an
 * instrument display, on a faint grid. It runs a stretch of clean peaks, then a dashed cut line,
 * then a stretch of mixed peaks, as an edited sample does after the cut site. The magnifying glass
 * holds still over it and shows what TracePulse reads out of the stretch beneath it: an indel
 * chart, all unedited over clean peaks, turning into that stretch's edits as a cut slides under.
 */

type Base = "A" | "C" | "G" | "T";
const BASES: Base[] = ["A", "C", "G", "T"];

/** Seconds for one peak to pass: about a base a second, slow enough to be calm. */
export const PEAK_S = 1.1;
/** Peaks per clean stretch, and per mixed stretch after it. */
const STRETCH = 14;
/** The position number the trace's index 0 is given in its labels. */
const READ_START = 120;
/** Indel sizes the glass charts, deletions to insertions; 0 is the unedited read. */
const SHIFTS = [-4, -3, -2, -1, 0, 1, 2];
/** Main edits a stretch can carry, so each stretch reads as a different sample. */
const TOP_SHIFTS = [-1, 1, -2, -4, -3, 2, -1, 1];

/** A stable pseudo-random number in [0, 1) for each index, so the trace does not flicker. */
export function hash(i: number): number {
  let x = Math.imul(i + 1, 374761393);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
export const baseAt = (i: number): Base => BASES[Math.floor(hash(i) * 4)];
/** The second base of a mixed peak, never the same as the first. */
export const secondAt = (i: number): Base => BASES[(BASES.indexOf(baseAt(i)) + 1 + Math.floor(hash(i + 9001) * 3)) % 4];
export const mixedAt = (i: number): boolean => Math.floor(i / STRETCH) % 2 === 1;
/** A cut line sits just before the first peak of each mixed stretch. */
export const cutBefore = (i: number): boolean => mixedAt(i) && !mixedAt(i - 1);

/**
 * The outcome of mixed stretch `k`: the share of reads at each indel size. A main edit, one or
 * two minor ones, and some reads left unedited, as in an edited pool. Shares add up to 1.
 */
export function outcomeOf(k: number): Map<number, number> {
  const top = TOP_SHIFTS[Math.floor(hash(k + 501) * TOP_SHIFTS.length)];
  const wt = 0.08 + 0.12 * hash(k + 502);
  const main = (1 - wt) * (0.55 + 0.25 * hash(k + 503));
  const others = SHIFTS.filter((d) => d !== 0 && d !== top);
  const a = others[Math.floor(hash(k + 504) * others.length)];
  const b = others.filter((d) => d !== a)[Math.floor(hash(k + 505) * (others.length - 1))];
  const rest = 1 - wt - main;
  return new Map([[0, wt], [top, main], [a, rest * 0.65], [b, rest * 0.35]]);
}

/** Read the label of an indel size the way the app does: −1 del, +1 ins. */
export const shiftName = (d: number): string => (d === 0 ? "Unedited" : d < 0 ? `\u2212${-d} del` : `+${d} ins`);

export type Rect = { x: number; y: number; w: number; h: number };
export type Layout = { width: number; height: number; dpr: number; lens: Rect; shield: Rect | null };

export type LogoScene = {
  layout(next: Layout): void;
  /** Advance by `dt` seconds and draw. A `dt` of 0 draws the current frame again. */
  tick(dt: number): void;
  /** Draw from now on in these colours: the light or the dark theme's stage. */
  setStage(next: Stage): void;
};

type Peak = { b: Base; h: number; at: number };

/** The peaks of position i: one, or two overlapping in a mixed stretch. Heights are 0–1. */
function peaksAt(i: number): Peak[] {
  const h = 0.6 + 0.4 * hash(i + 77);
  return mixedAt(i)
    ? [{ b: baseAt(i), h: h * 0.62, at: 0 }, { b: secondAt(i), h: h * 0.45, at: 0.08 }]
    : [{ b: baseAt(i), h, at: 0 }];
}

export function createLogoScene(canvas: HTMLCanvasElement): LogoScene | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  let L: Layout = { width: 1, height: 1, dpr: 1, lens: { x: 0, y: 0, w: 1, h: 1 }, shield: null };
  // Distance travelled, in pixels of the full-width trace
  let scroll = 0;
  let S: Stage = STAGE;

  /** Spacing of peaks and the trace's baseline and height across the stage. */
  const stageGeom = () => {
    const { height: H } = L;
    const dx = Math.max(14, H * 0.085);
    return { dx, baseline: H * 0.8, amp: H * 0.48, sigma: dx * 0.27 };
  };
  const lensGeom = () => {
    const { lens } = L;
    const R = Math.min(lens.w, lens.h) * 0.36;
    return { R, cx: lens.x + lens.w * 0.42, cy: lens.y + lens.h * 0.42 };
  };

  /**
   * Trace each base's channel as one path. Position i sits at x = x0 + i * dx; y grows upward
   * from the baseline. `from`/`to` bound the stretch of x drawn.
   */
  function traceChannels(x0: number, dx: number, baseline: number, amp: number, sigma: number, from: number, to: number) {
    for (const b of BASES) {
      ctx!.strokeStyle = S.nt[b];
      ctx!.beginPath();
      for (let x = from; x <= to; x += 2) {
        const i0 = Math.round((x - x0) / dx);
        let y = 0;
        for (let i = i0 - 2; i <= i0 + 2; i++) {
          for (const p of peaksAt(i)) {
            if (p.b !== b) continue;
            const d = x - (x0 + (i + p.at) * dx);
            y += p.h * amp * Math.exp(-(d * d) / (2 * sigma * sigma));
          }
        }
        if (x === from) ctx!.moveTo(x, baseline - y);
        else ctx!.lineTo(x, baseline - y);
      }
      ctx!.stroke();
    }
  }

  function drawStage() {
    const { width: W, height: H } = L;
    const { dx, baseline, amp, sigma } = stageGeom();
    const x0 = -scroll;
    const iMin = Math.floor((0 - x0) / dx) - 1;
    const iMax = Math.ceil((W - x0) / dx) + 1;

    ctx!.fillStyle = S.bg;
    ctx!.fillRect(0, 0, W, H);

    // Grid: level lines, and a tick every ten bases that travels with the trace
    ctx!.strokeStyle = S.grid;
    ctx!.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const y = Math.round(baseline - (amp * k) / 4) + 0.5;
      ctx!.beginPath();
      ctx!.moveTo(0, y);
      ctx!.lineTo(W, y);
      ctx!.stroke();
    }
    ctx!.font = `500 ${Math.max(9, H * 0.045)}px ${FONT_MONO}`;
    ctx!.textAlign = "center";
    ctx!.textBaseline = "top";
    for (let i = iMin; i <= iMax; i++) {
      if (i % 10 !== 0) continue;
      const x = Math.round(x0 + i * dx) + 0.5;
      ctx!.beginPath();
      ctx!.moveTo(x, baseline - amp);
      ctx!.lineTo(x, baseline);
      ctx!.stroke();
      ctx!.fillStyle = S.label;
      // Numbered like positions in a read, which never start below 1
      ctx!.fillText(String(i + READ_START), x, baseline - amp - H * 0.08);
    }

    // The trace, quiet enough to sit behind the name
    ctx!.globalAlpha = 0.6;
    ctx!.lineWidth = 1.5;
    ctx!.lineJoin = "round";
    traceChannels(x0, dx, baseline, amp, sigma, 0, W);
    ctx!.globalAlpha = 1;

    // Base calls under the trace; a mixed position is called N
    ctx!.font = `600 ${Math.max(9, H * 0.05)}px ${FONT_MONO}`;
    for (let i = iMin; i <= iMax; i++) {
      const x = x0 + i * dx;
      const call = mixedAt(i) ? "N" : baseAt(i);
      ctx!.fillStyle = call === "N" ? S.label : S.nt[call as Base];
      ctx!.globalAlpha = 0.55;
      ctx!.fillText(call, x, baseline + H * 0.03);
    }
    ctx!.globalAlpha = 1;

    // Cut lines between the clean and the mixed stretch
    ctx!.strokeStyle = S.readLine;
    ctx!.fillStyle = S.readLine;
    ctx!.setLineDash([3, 4]);
    ctx!.font = `500 ${Math.max(9, H * 0.045)}px ${FONT_MONO}`;
    for (let i = iMin; i <= iMax; i++) {
      if (!cutBefore(i)) continue;
      const x = Math.round(x0 + (i - 0.5) * dx) + 0.5;
      ctx!.globalAlpha = 0.7;
      ctx!.beginPath();
      ctx!.moveTo(x, baseline - amp - H * 0.02);
      ctx!.lineTo(x, baseline + H * 0.1);
      ctx!.stroke();
      ctx!.fillText("cut", x, baseline + H * 0.1);
    }
    ctx!.setLineDash([]);
    ctx!.globalAlpha = 1;

    // The trace comes in and goes out softly at the edges
    const edge = Math.min(W * 0.1, 140);
    for (const [from, to] of [[0, edge], [W, W - edge]]) {
      const g = ctx!.createLinearGradient(from, 0, to, 0);
      g.addColorStop(0, S.bg);
      g.addColorStop(1, S.clear);
      ctx!.fillStyle = g;
      ctx!.fillRect(Math.min(from, to), 0, edge, H);
    }

    // A darker field behind the glass and the name, so they read over the trace
    const { R, cx, cy } = lensGeom();
    const halo = ctx!.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.8);
    halo.addColorStop(0, S.shade);
    halo.addColorStop(1, S.clear);
    ctx!.fillStyle = halo;
    ctx!.fillRect(0, 0, W, H);
    if (L.shield) {
      const s = L.shield;
      ctx!.save();
      ctx!.shadowColor = S.bg;
      ctx!.shadowBlur = 36;
      ctx!.fillStyle = S.shade;
      ctx!.fillRect(s.x - 12, s.y - 8, s.w + 24, s.h + 16);
      ctx!.restore();
    }
  }

  function drawGlass() {
    const { dx } = stageGeom();
    const { R, cx, cy } = lensGeom();

    // Handle
    const a = Math.PI / 4;
    const h0 = 1.02 * R, h1 = 1.78 * R;
    const hg = ctx!.createLinearGradient(cx + Math.cos(a) * h0, cy + Math.sin(a) * h0, cx + Math.cos(a) * h1, cy + Math.sin(a) * h1);
    hg.addColorStop(0, S.handleFrom);
    hg.addColorStop(1, S.handleTo);
    ctx!.strokeStyle = hg;
    ctx!.lineCap = "round";
    ctx!.lineWidth = R * 0.2;
    ctx!.beginPath();
    ctx!.moveTo(cx + Math.cos(a) * h0, cy + Math.sin(a) * h0);
    ctx!.lineTo(cx + Math.cos(a) * h1, cy + Math.sin(a) * h1);
    ctx!.stroke();

    // Glass, showing the trace that lies under its centre, enlarged
    ctx!.save();
    ctx!.beginPath();
    ctx!.arc(cx, cy, R, 0, Math.PI * 2);
    ctx!.clip();
    const gg = ctx!.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R);
    gg.addColorStop(0, S.glassHi);
    gg.addColorStop(1, S.glass);
    ctx!.fillStyle = gg;
    ctx!.fillRect(cx - R, cy - R, R * 2, R * 2);

    // What lies under the glass: how much of it is a mixed stretch, and which one
    const centre = (cx + scroll) / dx;
    const span = R / dx;
    let mixed = 0;
    let stretch = 1;
    for (let i = Math.floor(centre - span); i <= Math.ceil(centre + span); i++) {
      if (!mixedAt(i)) continue;
      mixed++;
      stretch = Math.floor(i / STRETCH);
    }
    const m = Math.min(1, mixed / (2 * span + 1));
    const outcome = outcomeOf(stretch);
    const share = (d: number) => (d === 0 ? 1 - m + m * (outcome.get(0) ?? 0) : m * (outcome.get(d) ?? 0));

    // The indel chart: one bar per size, frameshifts red, in-frame indigo, unedited outlined
    const base = cy + R * 0.28;
    const top = cy - R * 0.62;
    const left = cx - R * 0.7;
    const step = (R * 1.4) / SHIFTS.length;
    const bw = step * 0.7;
    ctx!.strokeStyle = S.grid;
    ctx!.lineWidth = 1;
    for (const f of [0.5, 1]) {
      const y = base - (base - top) * f;
      ctx!.beginPath();
      ctx!.moveTo(left, y);
      ctx!.lineTo(left + step * SHIFTS.length, y);
      ctx!.stroke();
    }
    SHIFTS.forEach((d, k) => {
      const h = (base - top) * share(d);
      const x = left + k * step + (step - bw) / 2;
      if (d === 0) {
        ctx!.strokeStyle = S.wt;
        ctx!.lineWidth = 1.2;
        ctx!.strokeRect(x, base - h, bw, h);
      } else {
        ctx!.fillStyle = d % 3 === 0 ? S.inFrame : S.frameshift;
        ctx!.fillRect(x, base - h, bw, h);
      }
    });
    ctx!.strokeStyle = S.wt;
    ctx!.beginPath();
    ctx!.moveTo(left, base + 0.5);
    ctx!.lineTo(left + step * SHIFTS.length, base + 0.5);
    ctx!.stroke();

    // The call under the chart: the largest share, as the results page would name it
    const lead = SHIFTS.reduce((best, d) => (share(d) > share(best) ? d : best), 0);
    ctx!.textAlign = "center";
    ctx!.textBaseline = "top";
    ctx!.font = `600 ${R * 0.15}px ${FONT_MONO}`;
    ctx!.fillStyle = lead === 0 ? S.wt : lead % 3 === 0 ? S.inFrame : S.frameshift;
    ctx!.fillText(`${shiftName(lead)} \u00b7 ${Math.round(share(lead) * 100)}%`, cx, base + R * 0.1);

    ctx!.strokeStyle = S.glint;
    ctx!.lineWidth = R * 0.05;
    ctx!.beginPath();
    ctx!.arc(cx, cy, R * 0.82, Math.PI * 1.08, Math.PI * 1.42);
    ctx!.stroke();
    ctx!.restore();

    // Ring
    const rg = ctx!.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    rg.addColorStop(0, S.ringFrom);
    rg.addColorStop(1, S.ringTo);
    ctx!.strokeStyle = rg;
    ctx!.lineWidth = R * 0.1;
    ctx!.beginPath();
    ctx!.arc(cx, cy, R, 0, Math.PI * 2);
    ctx!.stroke();
  }

  function draw() {
    drawStage();
    drawGlass();
  }

  return {
    layout(next) {
      L = next;
      const { width: W, height: H, dpr } = L;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Open with a cut line under the glass, so a still frame shows clean and mixed peaks
      if (scroll === 0) {
        const { dx } = stageGeom();
        scroll = (STRETCH - 0.5) * dx - lensGeom().cx;
      }
      draw();
    },
    tick(dt) {
      scroll += (stageGeom().dx / PEAK_S) * dt;
      draw();
    },
    setStage(next) {
      S = next;
      draw();
    },
  };
}
