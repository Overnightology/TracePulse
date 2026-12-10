/**
 * The analysis's figures as standalone SVG files, made from the same drawing code the app
 * shows them with:
 *   chromatograms  drawn by drawChromatogram onto an SvgCanvas instead of a canvas
 *   outcome plots  the Outcome tab's own SVG components, with their stylesheet colours and
 *                  fonts written onto each element so the file renders the same outside the app
 *   tables         the allele table and the base conversion grid, laid out by the browser
 *                  and converted box by box (htmlSvg.ts)
 */

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { CHROM_HEIGHT, drawChromatogram } from "../features/results/chromatogram/draw";
import type { LabelledView } from "../features/results/chromatogram/views";
import { FONT_SANS, PALETTE } from "../design/palette";
import { htmlToSvg } from "./htmlSvg";
import { escapeXml, SvgCanvas } from "./svgCanvas";

const SVG_NS = "http://www.w3.org/2000/svg";
const WIDTH = 960;
const LABEL_H = 18; // the track label above each chromatogram, as in the app
const GAP = 12;

const open = (w: number, h: number) =>
  `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n<rect width="100%" height="100%" fill="${PALETTE.paper}"/>`;

/** Chromatogram tracks stacked as in the Chromatogram tab, each under its label. */
export function chromatogramSvg(tracks: LabelledView[], width = WIDTH): string {
  const step = LABEL_H + CHROM_HEIGHT + GAP;
  const height = tracks.length * step - GAP;
  const parts = [open(width, height)];
  tracks.forEach(({ label, view }, i) => {
    const y = i * step;
    const ctx = new SvgCanvas();
    drawChromatogram(ctx, view, width);
    parts.push(`<text x="0" y="${y + 12}" font-family="${FONT_SANS}" font-size="12" fill="${PALETTE.muted}">${escapeXml(label)}</text>`);
    parts.push(`<g transform="translate(0 ${y + LABEL_H})">\n${ctx.markup()}\n</g>`);
  });
  parts.push("</svg>");
  return parts.join("\n");
}

// Properties the stylesheet sets on the outcome plots
const SHAPE_PROPS = ["fill", "stroke", "stroke-width", "stroke-dasharray"];
const TEXT_PROPS = ["fill", "font-family", "font-size", "font-weight"];

/** Writes the computed stylesheet values onto `clone`, element by element, and drops the classes. */
function inlineStyles(source: Element, clone: Element): void {
  const style = getComputedStyle(source);
  const props = source.tagName.toLowerCase() === "text" ? TEXT_PROPS : source.tagName.toLowerCase() === "svg" || source.tagName.toLowerCase() === "g" ? [] : SHAPE_PROPS;
  for (const p of props) {
    const v = style.getPropertyValue(p);
    if (v && v !== "none" && !(p === "font-weight" && (v === "400" || v === "normal"))) clone.setAttribute(p, v);
    else if (p === "fill" && v === "none") clone.setAttribute("fill", "none");
  }
  for (const a of ["class", "data-testid", "style"]) clone.removeAttribute(a);
  Array.from(source.children).forEach((child, i) => inlineStyles(child, clone.children[i]));
}

interface Panel {
  markup: string;
  width: number;
  height: number;
}

/** One <figure>: its SVG, and its legend drawn underneath as SVG keys and text. */
function figurePanel(figure: Element): Panel | null {
  const svg = figure.querySelector("svg");
  if (!svg) return null;
  const [, , vw, vh] = (svg.getAttribute("viewBox") ?? "0 0 0 0").split(/\s+/).map(Number);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  inlineStyles(svg, clone);
  clone.removeAttribute("role");
  clone.setAttribute("width", String(vw));
  clone.setAttribute("height", String(vh));
  const parts = [new XMLSerializer().serializeToString(clone)];
  let height = vh;

  const caption = figure.querySelector("figcaption");
  if (caption) {
    const cs = getComputedStyle(caption);
    const size = parseFloat(cs.fontSize) || 12;
    const color = cs.color || PALETTE.ink;
    const y = vh + 8;
    let x = 0;
    for (const item of Array.from(caption.children)) {
      const key = item.querySelector(".tp-key");
      const text = item.textContent ?? "";
      if (key) {
        const ks = getComputedStyle(key);
        const border = parseFloat(ks.borderTopWidth) > 0 ? ` stroke="${ks.borderTopColor}" stroke-width="${parseFloat(ks.borderTopWidth)}"` : "";
        parts.push(`<rect x="${x + 0.5}" y="${y + 1.5}" width="9" height="9" rx="2" fill="${ks.backgroundColor || PALETTE.muted}"${border}/>`);
        x += 16;
      }
      parts.push(`<text x="${x}" y="${y + size - 2}" font-family="${escapeXml(cs.fontFamily || FONT_SANS)}" font-size="${size}" fill="${color}">${escapeXml(text)}</text>`);
      x += text.length * size * 0.6 + 16;
    }
    height = y + size + 4;
  }
  return { markup: parts.join("\n"), width: vw, height };
}

/**
 * An Outcome tab figure as SVG. The component is drawn off screen under the app's own
 * stylesheet, so each element takes the colours and fonts it has in the app.
 */
export function componentSvg(element: ReactElement, gap = 16): string {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  // Figures are for print and slides: always the light colours, whichever theme the app is in
  host.setAttribute("data-theme", "light");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${WIDTH}px;visibility:hidden`;
  host.innerHTML = renderToStaticMarkup(element);
  document.body.appendChild(host);
  try {
    const panels = Array.from(host.querySelectorAll("figure")).map(figurePanel).filter((p): p is Panel => p !== null);
    const width = panels.reduce((w, p) => w + p.width, 0) + gap * Math.max(0, panels.length - 1);
    const height = Math.max(0, ...panels.map((p) => p.height));
    const parts = [open(width, height)];
    let x = 0;
    for (const p of panels) {
      // Plots of a pair share their bottom edge, as in the app
      parts.push(`<g transform="translate(${x} ${height - p.height})">\n${p.markup}\n</g>`);
      x += p.width + gap;
    }
    parts.push("</svg>");
    return parts.join("\n");
  } finally {
    host.remove();
  }
}

/**
 * An Outcome tab figure drawn in HTML (the allele table, the base conversion grid) as SVG.
 * It is laid out off screen at its natural width under the app's stylesheet, then converted.
 */
export function htmlComponentSvg(element: ReactElement, pad = 8): string {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("data-theme", "light");
  // Not visibility:hidden, which the figure would inherit and the conversion would read
  host.style.cssText = "position:fixed;left:-100000px;top:0;width:max-content;pointer-events:none";
  host.innerHTML = renderToStaticMarkup(element);
  document.body.appendChild(host);
  try {
    const root = host.firstElementChild;
    if (!root) return `${open(0, 0)}\n</svg>`;
    const { markup, width, height } = htmlToSvg(root);
    return `${open(width + 2 * pad, height + 2 * pad)}\n<g transform="translate(${pad} ${pad})">\n${markup}\n</g>\n</svg>`;
  } finally {
    host.remove();
  }
}
