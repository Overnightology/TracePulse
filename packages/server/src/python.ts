import { spawn } from "node:child_process";
import type { ServerConfig } from "./config.js";

export class EngineError extends Error {
  constructor(public readonly code: string, message: string, public readonly status: number) {
    super(message);
  }
}

const STATUS_BY_CODE: Record<string, number> = {
  GUIDE_NOT_FOUND: 422,
  INVALID_GUIDE: 422,
  DONOR_INVALID: 422,
  PEGRNA_INVALID: 422,
  REVERSE_REFERENCE_INVALID: 422,
  PRIMERS_NOT_FOUND: 422,
  UNREADABLE_REFERENCE: 400,
  BAD_REQUEST: 400,
};

let maxRuns = Infinity;
let queueCap = Infinity;
let running = 0;
const waiting: (() => void)[] = [];

/** How long one engine process may run before it is killed. */
const ENGINE_TIMEOUT_MS = Number(process.env.TRACEPULSE_ENGINE_TIMEOUT_MS ?? 120_000);
/** Stop reading a run's stdout/stderr past this, so a runaway process cannot exhaust memory. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** How many engine processes may run at once; the rest wait their turn. */
export function setEngineConcurrency(n: number): void {
  maxRuns = n > 0 ? n : Infinity;
}

/** How many runs may wait for a slot; further callers are turned away with 503 rather than queued forever. */
export function setEngineQueueCap(n: number): void {
  queueCap = n > 0 ? n : Infinity;
}

async function slot(onWait?: (waiting: boolean) => void): Promise<() => void> {
  if (running >= maxRuns) {
    if (waiting.length >= queueCap) {
      throw new EngineError("ENGINE_BUSY", "The analysis engine is busy. Please try again in a moment.", 503);
    }
    onWait?.(true);
    await new Promise<void>((resolve) => waiting.push(resolve));
    onWait?.(false);
  }
  running++;
  return () => {
    running--;
    waiting.shift()?.();
  };
}

/**
 * Runs `python -m tracepulse_dsp.cli <args>` and resolves with its final JSON line.
 * `onWait` is told when the run starts waiting for a free engine and when it stops waiting.
 */
export async function runEngine(
  config: Pick<ServerConfig, "python" | "engineDir">,
  args: string[],
  onWait?: (waiting: boolean) => void
): Promise<any> {
  const release = await slot(onWait);
  try {
    return await spawnEngine(config, args);
  } finally {
    release();
  }
}

function spawnEngine(config: Pick<ServerConfig, "python" | "engineDir">, args: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.python, ["-m", "tracepulse_dsp.cli", ...args], { cwd: config.engineDir });
    let stdout = "";
    let stderr = "";
    const take = (buf: string, d: Buffer): string => (buf.length >= MAX_OUTPUT_BYTES ? buf : buf + d);
    child.stdout.on("data", (d) => (stdout = take(stdout, d)));
    child.stderr.on("data", (d) => (stderr = take(stderr, d)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new EngineError("ENGINE_TIMEOUT", `Analysis engine timed out after ${ENGINE_TIMEOUT_MS} ms`, 503));
    }, ENGINE_TIMEOUT_MS);
    timer.unref?.();
    child.on("error", (err) => {
      clearTimeout(timer);
      // The python path and the raw error stay in the server log, not in the client's response.
      console.error("Could not start the analysis engine:", config.python, err.message);
      reject(new EngineError("ENGINE_UNAVAILABLE", "The analysis engine is unavailable.", 500));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const last = stdout.trim().split("\n").pop() ?? "";
      let parsed: any;
      try {
        parsed = JSON.parse(last);
      } catch {
        // stderr can hold a stack trace or a file path; log it, keep it out of the response.
        console.error(`Analysis engine failed (exit ${code}):`, stderr.slice(-4000));
        reject(new EngineError("ENGINE_CRASHED", "The analysis engine failed to process this input.", 500));
        return;
      }
      if (parsed.status === "ok") resolve(parsed);
      else reject(new EngineError(parsed.code ?? "ENGINE_ERROR", parsed.message ?? "Unknown engine error", STATUS_BY_CODE[parsed.code] ?? 500));
    });
  });
}
