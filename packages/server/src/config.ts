import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");

export interface ServerConfig {
  dataDir: string;
  python: string;
  engineDir: string;
  offline: boolean;
  port: number;
  /**
   * A server open to anyone, with no login in front of it: no shared list of analyses,
   * IDs that cannot be guessed, analyses removed after
   * retentionDays, smaller uploads, a cap on engine runs, and no written assessment.
   */
  public: boolean;
  retentionDays: number;
  /** Count analyses anonymously in <data>/usage/runs.jsonl (src/usage.ts). TRACEPULSE_USAGE=0 turns it off. */
  usage: boolean;
  /** A MaxMind country database for the usage counts; without one the country stays empty. */
  geoDb: string | null;
  /** The built-in example reads, to tell an example run from a run on own data. */
  examplesDir: string | null;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    dataDir: path.resolve(process.env.TRACEPULSE_DATA_DIR ?? path.join(REPO_ROOT, "data")),
    python: process.env.TRACEPULSE_PYTHON ?? "python3",
    engineDir: path.join(REPO_ROOT, "packages/engine-dsp"),
    offline: process.env.TRACEPULSE_OFFLINE === "1",
    port: Number(process.env.PORT ?? 8787),
    public: process.env.TRACEPULSE_PUBLIC === "1",
    retentionDays: Number(process.env.TRACEPULSE_RETENTION_DAYS ?? 5),
    usage: process.env.TRACEPULSE_USAGE !== "0",
    geoDb: process.env.TRACEPULSE_GEOIP_DB || null,
    examplesDir: path.join(REPO_ROOT, "packages/web-ui/public/examples"),
    ...overrides,
  };
}
