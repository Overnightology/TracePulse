import { useEffect, useRef } from "react";
import { useElementWidth } from "../../../lib/useElementWidth";
import { useTheme } from "../../../lib/theme";
import { CHROM_HEIGHT, drawChromatogram, type ChromatogramView } from "./draw";

export function Chromatogram(props: ChromatogramView & { label: string }) {
  const { trace, startBase, endBase, cutBase, highlight, label, diffRefTrace, diffOffset, activeChannels } = props;
  const theme = useTheme();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = useElementWidth(wrap);
  const height = CHROM_HEIGHT;

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(width * dpr);
    el.height = height * dpr;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawChromatogram(ctx, { trace, startBase, endBase, cutBase, highlight, diffRefTrace, diffOffset, activeChannels }, width, height, theme);
  }, [trace, startBase, endBase, cutBase, highlight, width, diffRefTrace, diffOffset, activeChannels, theme]);

  return (
    <div className="tp-chrom">
      <div className="tp-chrom-label">{label}</div>
      {/* Measured inside the card's padding, so the canvas matches the space it is drawn in */}
      <div ref={wrap}>
        <canvas ref={canvas} role="img" aria-label={`${label} chromatogram`} />
      </div>
    </div>
  );
}
