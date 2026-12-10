/**
 * Turns a laid-out HTML figure (the allele table, the base conversion grid) into SVG, from
 * what the browser drew: each box's fill, border, outline and cut line, and each run of text,
 * at the positions the browser computed. The figure is the app's own component, rendered off
 * screen under the app's stylesheet, so the file matches the page.
 *
 * Covers what those figures use: backgrounds with rounded corners, borders, outlines, clipping
 * by overflow, a ::before or ::after line, and single-line text.
 */

import { escapeXml } from "./svgCanvas";

const n = (v: number): string => String(Math.round(v * 100) / 100);

let probe: CanvasRenderingContext2D | null | undefined;
function canvas2d(): CanvasRenderingContext2D | null {
  if (probe === undefined) {
    try {
      probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    } catch {
      probe = null;
    }
  }
  return probe ?? null;
}

const colourCache = new Map<string, { hex: string; alpha: number } | null>();

/**
 * A computed colour as hex and opacity. Browsers report color-mix() results as color(srgb …),
 * which SVG editors do not read, so the colour is painted on a 1 px canvas and read back.
 * Fully transparent colours come back null.
 */
export function solidColour(value: string): { hex: string; alpha: number } | null {
  if (!value || value === "transparent" || value === "none") return null;
  const cached = colourCache.get(value);
  if (cached !== undefined) return cached;
  let out: { hex: string; alpha: number } | null;
  const ctx = canvas2d();
  if (ctx) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    out = a === 0 ? null : { hex: `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`, alpha: Math.round((a / 255) * 100) / 100 };
  } else {
    // No canvas (tests): keep the value unless it is plainly transparent
    out = /rgba\([^)]*,\s*0\)$/.test(value) ? null : { hex: value, alpha: 1 };
  }
  colourCache.set(value, out);
  return out;
}

function paint(attr: "fill" | "stroke", value: string): string | null {
  const c = solidColour(value);
  if (!c) return null;
  return `${attr}="${escapeXml(c.hex)}"${c.alpha < 1 ? ` ${attr}-opacity="${c.alpha}"` : ""}`;
}

/** Distance from the top of a text box to its baseline, for the font it is set in. */
function ascent(style: CSSStyleDeclaration, height: number): number {
  const ctx = canvas2d();
  const size = parseFloat(style.fontSize) || 12;
  if (!ctx) return size * 0.8;
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const m = ctx.measureText("Hg");
  const a = m.fontBoundingBoxAscent;
  const d = m.fontBoundingBoxDescent;
  if (!a || !d) return size * 0.8;
  // The text box is the font's content area; centre it if the line is taller
  return (height - (a + d)) / 2 + a;
}

const DASH: Record<string, (w: number) => string> = {
  dashed: (w) => ` stroke-dasharray="${n(w * 3)} ${n(w * 2)}"`,
  dotted: (w) => ` stroke-dasharray="${n(w)} ${n(w)}" stroke-linecap="round"`,
};

function line(x1: number, y1: number, x2: number, y2: number, width: number, colour: string, style: string): string | null {
  const stroke = paint("stroke", colour);
  if (!stroke || width <= 0 || style === "none" || style === "hidden") return null;
  return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${stroke} stroke-width="${n(width)}"${DASH[style]?.(width) ?? ""}/>`;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The four borders of a box, each drawn along the middle of its own width. */
function borders(s: CSSStyleDeclaration, b: Box): string[] {
  const out: (string | null)[] = [];
  const side = (name: "Top" | "Right" | "Bottom" | "Left") => ({
    w: parseFloat(s.getPropertyValue(`border-${name.toLowerCase()}-width`)) || 0,
    c: s.getPropertyValue(`border-${name.toLowerCase()}-color`),
    st: s.getPropertyValue(`border-${name.toLowerCase()}-style`),
  });
  const t = side("Top"), r = side("Right"), bo = side("Bottom"), l = side("Left");
  out.push(line(b.x, b.y + t.w / 2, b.x + b.w, b.y + t.w / 2, t.w, t.c, t.st));
  out.push(line(b.x + b.w - r.w / 2, b.y, b.x + b.w - r.w / 2, b.y + b.h, r.w, r.c, r.st));
  out.push(line(b.x, b.y + b.h - bo.w / 2, b.x + b.w, b.y + b.h - bo.w / 2, bo.w, bo.c, bo.st));
  out.push(line(b.x + l.w / 2, b.y, b.x + l.w / 2, b.y + b.h, l.w, l.c, l.st));
  return out.filter((x): x is string => x !== null);
}

/** A ::before or ::after drawn as a line or a filled box, placed by its left, top, right and bottom. */
function pseudo(el: Element, which: "::before" | "::after", b: Box): string[] {
  const s = getComputedStyle(el, which);
  if (!s || !s.content || s.content === "none" || s.content === "normal") return [];
  const px = (v: string) => (v && v !== "auto" ? parseFloat(v) : null);
  const left = px(s.left), right = px(s.right), top = px(s.top), bottom = px(s.bottom);
  const width = px(s.width), height = px(s.height);
  const x = b.x + (left ?? 0);
  const y = b.y + (top ?? 0);
  const w = width ?? (left !== null && right !== null ? b.w - left - right : 0);
  const h = height ?? (top !== null && bottom !== null ? b.h - top - bottom : 0);
  const out: string[] = [];
  const fill = paint("fill", s.backgroundColor);
  if (fill && w > 0 && h > 0) out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" ${fill}/>`);
  out.push(...borders(s, { x, y, w, h }));
  return out;
}

/** Converts `root` and everything in it; coordinates are relative to root's top left. */
export function htmlToSvg(root: Element): { markup: string; width: number; height: number } {
  const origin = root.getBoundingClientRect();
  const out: string[] = [];
  const defs: string[] = [];
  let clipId = 0;
  const box = (r: DOMRect): Box => ({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });

  const walk = (el: Element, isRoot: boolean) => {
    const s = getComputedStyle(el);
    if (s.display === "none") return;
    const b = box(el.getBoundingClientRect());
    const radius = parseFloat(s.borderTopLeftRadius) || 0;
    const rx = radius ? ` rx="${n(radius)}"` : "";

    const fill = paint("fill", s.backgroundColor);
    if (fill && b.w > 0 && b.h > 0) out.push(`<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}"${rx} ${fill}/>`);
    out.push(...borders(s, b));
    out.push(...pseudo(el, "::before", b));

    // Children clipped to this box when it hides its overflow (not the figure itself)
    const clips = !isRoot && /hidden|clip|auto|scroll/.test(`${s.overflowX} ${s.overflowY}`);
    if (clips) {
      const id = `clip${clipId++}`;
      defs.push(`<clipPath id="${id}"><rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}"${rx}/></clipPath>`);
      out.push(`<g clip-path="url(#${id})">`);
    }
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE) walk(node as Element, false);
      else if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.textContent ?? "";
        const text = raw.replace(/\s+/g, " ").trim();
        if (!text) continue;
        // The box of the text itself, without the white space around it
        const range = document.createRange();
        range.setStart(node, raw.length - raw.trimStart().length);
        range.setEnd(node, raw.trimEnd().length);
        const r = range.getBoundingClientRect();
        const fillText = paint("fill", s.color);
        if (!fillText) continue;
        const weight = s.fontWeight && s.fontWeight !== "400" && s.fontWeight !== "normal" ? ` font-weight="${s.fontWeight}"` : "";
        out.push(
          `<text x="${n(r.left - origin.left)}" y="${n(r.top - origin.top + ascent(s, r.height))}" font-family="${escapeXml(s.fontFamily)}" font-size="${n(parseFloat(s.fontSize) || 12)}"${weight} ${fillText} >${escapeXml(text)}</text>`
        );
      }
    }
    if (clips) out.push("</g>");
    out.push(...pseudo(el, "::after", b));

    // Outlines paint over the content, inset by a negative offset
    const ow = parseFloat(s.outlineWidth) || 0;
    if (ow > 0 && s.outlineStyle !== "none") {
      const stroke = paint("stroke", s.outlineColor);
      const off = parseFloat(s.outlineOffset) || 0;
      const inset = -off - ow / 2; // the stroke's centre line, inside the box for a negative offset
      if (stroke) {
        out.push(
          `<rect x="${n(b.x + inset)}" y="${n(b.y + inset)}" width="${n(b.w - 2 * inset)}" height="${n(b.h - 2 * inset)}"${rx} fill="none" ${stroke} stroke-width="${n(ow)}"${DASH[s.outlineStyle]?.(ow) ?? ""}/>`
        );
      }
    }
  };

  walk(root, true);
  const markup = (defs.length ? `<defs>${defs.join("")}</defs>\n` : "") + out.join("\n");
  return { markup, width: Math.ceil(root.scrollWidth || origin.width), height: Math.ceil(root.scrollHeight || origin.height) };
}
