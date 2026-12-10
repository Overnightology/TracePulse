/**
 * A stand-in for a canvas 2D context that writes what is drawn on it as SVG elements.
 * The chromatogram is drawn through drawChromatogram on either one, so the exported SVG
 * is the figure the app shows, not a redrawing of it.
 *
 * Only the calls drawChromatogram makes are implemented.
 */

import type { Ctx2D } from "../features/results/chromatogram/draw";

interface State {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  lineCap: CanvasLineCap;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  dash: number[];
  transform: string[];
}

const ANCHOR: Record<CanvasTextAlign, string> = { left: "start", start: "start", center: "middle", right: "end", end: "end" };
const BASELINE: Partial<Record<CanvasTextBaseline, string>> = { top: "hanging", middle: "central", bottom: "text-after-edge" };

export const escapeXml = (text: string | number): string =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const n = (v: number): string => String(Math.round(v * 100) / 100);

/** "rgba(r, g, b, a)" becomes rgb plus a separate opacity, which every SVG editor reads. */
function paint(attr: "fill" | "stroke", color: string): string {
  const m = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(color);
  if (!m) return `${attr}="${escapeXml(color)}"`;
  return `${attr}="rgb(${m[1]},${m[2]},${m[3]})" ${attr}-opacity="${m[4]}"`;
}

/** "600 13px JetBrains Mono, Menlo, monospace" as SVG font attributes. */
function fontAttrs(font: string): { attrs: string; size: number } {
  const m = /^(?:(\d{3}|bold|normal)\s+)?([\d.]+)px\s+(.+)$/.exec(font.trim());
  if (!m) return { attrs: "", size: 10 };
  const weight = m[1] && m[1] !== "normal" && m[1] !== "400" ? ` font-weight="${m[1]}"` : "";
  return { attrs: `font-family="${escapeXml(m[3])}" font-size="${m[2]}"${weight}`, size: Number(m[2]) };
}

export class SvgCanvas implements Ctx2D {
  private state: State = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineJoin: "miter",
    lineCap: "butt",
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    dash: [],
    transform: [],
  };
  private stack: State[] = [];
  private path: string[] = [];
  private readonly out: string[] = [];

  get fillStyle() { return this.state.fillStyle; }
  set fillStyle(v: string | CanvasGradient | CanvasPattern) { this.state.fillStyle = String(v); }
  get strokeStyle() { return this.state.strokeStyle; }
  set strokeStyle(v: string | CanvasGradient | CanvasPattern) { this.state.strokeStyle = String(v); }
  get lineWidth() { return this.state.lineWidth; }
  set lineWidth(v: number) { this.state.lineWidth = v; }
  get lineJoin() { return this.state.lineJoin; }
  set lineJoin(v: CanvasLineJoin) { this.state.lineJoin = v; }
  get lineCap() { return this.state.lineCap; }
  set lineCap(v: CanvasLineCap) { this.state.lineCap = v; }
  get font() { return this.state.font; }
  set font(v: string) { this.state.font = v; }
  get textAlign() { return this.state.textAlign; }
  set textAlign(v: CanvasTextAlign) { this.state.textAlign = v; }
  get textBaseline() { return this.state.textBaseline; }
  set textBaseline(v: CanvasTextBaseline) { this.state.textBaseline = v; }

  setLineDash(segments: number[]): void { this.state.dash = [...segments]; }
  save(): void { this.stack.push({ ...this.state, dash: [...this.state.dash], transform: [...this.state.transform] }); }
  restore(): void { this.state = this.stack.pop() ?? this.state; }
  translate(x: number, y: number): void { this.state.transform.push(`translate(${n(x)} ${n(y)})`); }
  rotate(radians: number): void { this.state.transform.push(`rotate(${n((radians * 180) / Math.PI)})`); }

  beginPath(): void { this.path = []; }
  moveTo(x: number, y: number): void { this.path.push(`M${n(x)} ${n(y)}`); }
  lineTo(x: number, y: number): void { this.path.push(`L${n(x)} ${n(y)}`); }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void { this.path.push(`Q${n(cx)} ${n(cy)} ${n(x)} ${n(y)}`); }

  private transformAttr(): string {
    return this.state.transform.length ? ` transform="${this.state.transform.join(" ")}"` : "";
  }

  stroke(): void {
    if (this.path.length === 0) return;
    const s = this.state;
    const dash = s.dash.length ? ` stroke-dasharray="${s.dash.join(" ")}"` : "";
    const join = s.lineJoin !== "miter" ? ` stroke-linejoin="${s.lineJoin}"` : "";
    const cap = s.lineCap !== "butt" ? ` stroke-linecap="${s.lineCap}"` : "";
    this.out.push(`<path d="${this.path.join("")}" fill="none" ${paint("stroke", s.strokeStyle)} stroke-width="${n(s.lineWidth)}"${join}${cap}${dash}${this.transformAttr()}/>`);
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" ${paint("fill", this.state.fillStyle)}${this.transformAttr()}/>`);
  }

  fillText(text: string, x: number, y: number): void {
    const s = this.state;
    const baseline = BASELINE[s.textBaseline] ? ` dominant-baseline="${BASELINE[s.textBaseline]}"` : "";
    this.out.push(
      `<text x="${n(x)}" y="${n(y)}" ${fontAttrs(s.font).attrs} text-anchor="${ANCHOR[s.textAlign]}"${baseline} ${paint("fill", s.fillStyle)}${this.transformAttr()}>${escapeXml(text)}</text>`
    );
  }

  /** Monospace advance; only used to keep ruler numbers inside the frame. */
  measureText(text: string): TextMetrics {
    return { width: text.length * fontAttrs(this.state.font).size * 0.6 } as TextMetrics;
  }

  /** The elements drawn so far. */
  markup(): string {
    return this.out.join("\n");
  }
}
