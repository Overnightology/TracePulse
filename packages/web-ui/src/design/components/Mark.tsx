import { useId } from "react";

/** Three chromatogram peaks on the accent tile: a Sanger trace, which is what TracePulse reads. */
export function Mark({ size = 22 }: { size?: number }) {
  // Unique per instance, so two marks on one page do not share a gradient
  const fill = `tp-mark-fill-${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="tp-mark">
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--mark-from)" />
          <stop offset="1" stopColor="var(--mark-to)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${fill})`} />
      <path d={TRACE} fill="none" stroke="var(--on-ink)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Upper envelope of three Gaussian peaks (heights 9, 15, 11) on a baseline at y = 24
const TRACE =
  "M5 23.9L5.5 23.7L6 23.4L6.5 22.8L7 21.8L7.5 20.3L8 18.5L8.5 16.8L9 15.5L9.5 15L10 15.5L10.5 16.8L11 18.5L11.5 20.3L12 21.8L12.5 22.8" +
  "L13 22L13.5 20.3L14 17.8L14.5 14.9L15 12L15.5 9.8L16 9L16.5 9.8L17 12L17.5 14.9L18 17.8L18.5 20.3L19 22L19.5 22.5L20 21.3L20.5 19.5" +
  "L21 17.3L21.5 15.2L22 13.6L22.5 13L23 13.6L23.5 15.2L24 17.3L24.5 19.5L25 21.3L25.5 22.5L26 23.3L26.5 23.7L27 23.9";
