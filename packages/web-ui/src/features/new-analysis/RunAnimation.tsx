import { useEffect, useState } from "react";

/**
 * Shown while an analysis runs: a pixel-art Cas9 runs along a DNA strand, catches the cell
 * ahead of it, snaps, and the chase starts again. With reduced motion the scene stands still.
 */

const PX = 2; // one sprite pixel in viewBox units

// '#' is a filled pixel. The Cas9 faces right; its jaw and legs are drawn separately.
const CAS9_BODY = [
  "..........######",
  ".........##.####",
  ".........#######",
  ".........#######",
  "#.......#####...",
  "#......######...",
  "##....#######...",
  "###..########...",
  ".############...",
  "..##########....",
  "...########.....",
];
const JAW_OPEN = [".............###", "..............##"]; // lower jaw dropped below the snout
const JAW_SHUT = ["............####"];
const LEGS_A = ["....##..#.......", "....#...##......"];
const LEGS_B = ["....#...##......", "....##...#......"];

const CELL = [
  "....####....",
  "..##....##..",
  ".#........#.",
  ".#...##...#.",
  "#...####...#",
  "#...####...#",
  "#....##....#",
  "#..........#",
  ".#........#.",
  "..##....##..",
  "....####....",
];

function Sprite({ rows, x, y, className }: { rows: string[]; x: number; y: number; className: string }) {
  return (
    <g className={className}>
      {rows.flatMap((row, r) =>
        [...row].map((c, col) =>
          c === "#" ? <rect key={`${r}-${col}`} x={x + col * PX} y={y + r * PX} width={PX} height={PX} /> : null
        )
      )}
    </g>
  );
}

const BASES = ["a", "c", "g", "t", "g", "a", "t", "c"];

/** DNA as two backbones with coloured rungs, twice as wide as the stage so it can scroll. */
function Strand() {
  return (
    <g className="tp-run-strand">
      <rect className="tp-run-backbone" x={0} y={66} width={480} height={PX} />
      <rect className="tp-run-backbone" x={0} y={76} width={480} height={PX} />
      {Array.from({ length: 60 }, (_, i) => (
        <rect key={i} className={`tp-run-base is-${BASES[i % BASES.length]}`} x={i * 8 + 2} y={68} width={PX} height={8} />
      ))}
    </g>
  );
}

/**
 * The steps advance on a clock spread over `spanMs`, but never past `ceiling`, the last step
 * of the stage the server says it is in: a quick run ticks through evenly, a slow one waits at
 * the step that is really taking the time. Without a `ceiling` only the clock decides, and the
 * last step stays running until the analysis has `finished`. `waiting` says the run is queued
 * for a free engine.
 */
export function RunAnimation(props: {
  startedAt: number;
  steps: string[];
  spanMs: number;
  finished: boolean;
  ceiling?: number;
  waiting?: boolean;
}) {
  const { startedAt, steps, spanMs, finished, waiting = false } = props;
  const ceiling = Math.min(props.ceiling ?? steps.length - 1, steps.length - 1);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - startedAt);
  const seconds = Math.floor(elapsed / 1000);
  const each = spanMs / Math.max(1, steps.length);
  const byClock = each > 0 ? Math.floor(elapsed / each) : steps.length;
  // Index of the running step; every step before it is done
  const current = finished ? Math.min(byClock, steps.length) : Math.min(byClock, ceiling);

  return (
    <div className="tp-run" role="status" aria-live="polite" data-testid="run-animation">
      <svg className="tp-run-stage" viewBox="0 26 200 56" shapeRendering="crispEdges" aria-hidden="true">
        <Strand />
        <g className="tp-run-cas9">
          <Sprite rows={CAS9_BODY} x={40} y={40} className="tp-run-ink" />
          <Sprite rows={JAW_OPEN} x={40} y={50} className="tp-run-ink tp-run-jaw-open" />
          <Sprite rows={JAW_SHUT} x={40} y={48} className="tp-run-ink tp-run-jaw-shut" />
          <Sprite rows={LEGS_A} x={40} y={62} className="tp-run-ink tp-run-legs-a" />
          <Sprite rows={LEGS_B} x={40} y={62} className="tp-run-ink tp-run-legs-b" />
          <text className="tp-run-tag" x={58} y={37}>Cas9</text>
        </g>
        <g className="tp-run-cell">
          <Sprite rows={CELL} x={0} y={42} className="tp-run-membrane" />
        </g>
        <g className="tp-run-snip">
          <Sprite rows={["#...#", ".#.#.", "..#..", ".#.#.", "#...#"]} x={78} y={34} className="tp-run-accent" />
        </g>
      </svg>
      <p className="tp-run-title">{waiting && !finished ? "Waiting for a free analysis slot" : "Running analysis"}</p>
      <p className="tp-run-time num">{seconds} s</p>
      <ol className="tp-run-steps" data-testid="run-steps">
        {steps.map((step, i) => {
          const state = i < current ? "done" : i === current ? "running" : "pending";
          return (
            <li key={step} className={`tp-run-step is-${state}`} data-state={state}>
              <span className="tp-run-mark" aria-hidden="true" />
              <span className="tp-run-step-text">{step}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
