/**
 * Anonymous usage counts: one line per analysis that was started, appended to
 * <data>/usage/runs.jsonl. It answers "how many people use this, for which kind of edit, from
 * which countries" without keeping anything that points at a person or at their work:
 *
 *   - the day, not the time;
 *   - the kind of edit and the size of the run, not the guide, the gene or a file name;
 *   - the country of the address, looked up in a local database, never the address;
 *   - a visitor token: a keyed hash of the address whose key lives only in memory and is
 *     replaced every day, so two runs on one day can be told to come from one visitor, and
 *     nothing links one day to the next.
 *
 * The file is not swept with the analyses. Nothing here may break an analysis: every failure
 * is swallowed.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { Reader, type CountryResponse } from "mmdb-lib";

export interface UsageEvent {
  day: string;
  instance: "public" | "private";
  version: string;
  mode: string;
  /** CBE or ABE for base editing, otherwise null. */
  editor: string | null;
  /** A second guide was given (an excision). */
  two_guides: boolean;
  samples: number;
  /** A reverse read of the reference was given. */
  reverse: boolean;
  /** Every edited read is one of the built-in examples; null when that cannot be told. */
  example: boolean | null;
  country: string | null;
  visitor: string | null;
  /** The analysis finished and was stored. */
  ok: boolean;
  /** Written afterwards from stored analyses, so it has no country and no visitor. */
  backfilled?: true;
}

export interface UsageRun {
  ip: string | null;
  mode: string;
  editor: string | null;
  twoGuides: boolean;
  sampleFiles: string[];
  reverse: boolean;
  ok: boolean;
}

export interface UsageOptions {
  dataDir: string;
  instance: "public" | "private";
  version: string;
  /** A MaxMind country database (.mmdb); without one the country is null. */
  geoDb?: string | null;
  /** Where the built-in example reads are; without it `example` is null. */
  examplesDir?: string | null;
  now?: () => Date;
}

const MODE_RE = /^[A-Z_]{1,20}$/;

export function usageFile(dataDir: string): string {
  return path.join(dataDir, "usage", "runs.jsonl");
}

async function sha1(file: string): Promise<string> {
  return createHash("sha1").update(await fs.readFile(file)).digest("hex");
}

/** The hashes of every .ab1 under dir, or null when the directory is not there. */
export async function exampleHashes(dir: string | null | undefined): Promise<Set<string> | null> {
  if (!dir) return null;
  const out = new Set<string>();
  const walk = async (d: string): Promise<void> => {
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(p);
      else if (entry.name.toLowerCase().endsWith(".ab1")) out.add(await sha1(p));
    }
  };
  try {
    await walk(dir);
  } catch {
    return null;
  }
  return out.size > 0 ? out : null;
}

/** True when every file is a built-in example; null when it cannot be told. */
export async function allExamples(files: string[], known: Set<string> | null): Promise<boolean | null> {
  if (!known || files.length === 0) return null;
  try {
    for (const f of files) if (!known.has(await sha1(f))) return false;
    return true;
  } catch {
    return null;
  }
}

export class UsageLog {
  private salt = randomBytes(32);
  private saltDay = "";
  private geo: Promise<Reader<CountryResponse> | null> | null = null;
  private examples: Promise<Set<string> | null> | null = null;
  private readonly now: () => Date;

  constructor(private readonly opts: UsageOptions) {
    this.now = opts.now ?? (() => new Date());
  }

  private visitor(ip: string | null, day: string): string | null {
    if (!ip) return null;
    if (day !== this.saltDay) {
      this.salt = randomBytes(32);
      this.saltDay = day;
    }
    return createHmac("sha256", this.salt).update(ip).digest("hex").slice(0, 12);
  }

  private async country(ip: string | null): Promise<string | null> {
    if (!ip || !this.opts.geoDb || net.isIP(ip) === 0) return null;
    this.geo ??= fs
      .readFile(this.opts.geoDb)
      .then((buf) => new Reader<CountryResponse>(buf))
      .catch(() => null);
    try {
      return (await this.geo)?.get(ip)?.country?.iso_code ?? null;
    } catch {
      return null;
    }
  }

  /** Append one run. Never throws. */
  async record(run: UsageRun): Promise<void> {
    try {
      const day = this.now().toISOString().slice(0, 10);
      this.examples ??= exampleHashes(this.opts.examplesDir);
      const event: UsageEvent = {
        day,
        instance: this.opts.instance,
        version: this.opts.version,
        mode: MODE_RE.test(run.mode) ? run.mode : "OTHER",
        editor: run.editor === "CBE" || run.editor === "ABE" ? run.editor : null,
        two_guides: run.twoGuides,
        samples: run.sampleFiles.length,
        reverse: run.reverse,
        example: await allExamples(run.sampleFiles, await this.examples),
        country: await this.country(run.ip),
        visitor: this.visitor(run.ip, day),
        ok: run.ok,
      };
      const file = usageFile(this.opts.dataDir);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, JSON.stringify(event) + "\n");
    } catch (err) {
      console.error("usage log failed:", err);
    }
  }
}

export function parseUsage(text: string): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as UsageEvent);
    } catch {
      // a torn line from a crash mid-write: skip it
    }
  }
  return out;
}

export interface UsageSummary {
  month: string;
  instance: string;
  runs: number;
  failed: number;
  own_data: number;
  examples: number;
  samples: number;
  /** Distinct visitor tokens, each counted once per day it appears. Backfilled runs have none. */
  visitor_days: number;
  modes: Record<string, number>;
  countries: Record<string, number>;
  /** Distinct visitor-days per country. */
  visitor_days_by_country: Record<string, number>;
}

const bump = (o: Record<string, number>, k: string) => {
  o[k] = (o[k] ?? 0) + 1;
};

/** One row per month and instance, oldest first. */
export function summarize(events: UsageEvent[]): UsageSummary[] {
  const rows = new Map<string, UsageSummary & { seen: Set<string> }>();
  for (const e of events) {
    const month = e.day.slice(0, 7);
    const key = `${month} ${e.instance}`;
    let row = rows.get(key);
    if (!row) {
      row = { month, instance: e.instance, runs: 0, failed: 0, own_data: 0, examples: 0, samples: 0, visitor_days: 0, modes: {}, countries: {}, visitor_days_by_country: {}, seen: new Set() };
      rows.set(key, row);
    }
    row.runs++;
    if (!e.ok) row.failed++;
    if (e.example === true) row.examples++;
    if (e.example === false) row.own_data++;
    row.samples += e.samples;
    bump(row.modes, e.mode === "BASE_EDITING" && e.editor ? `BASE_EDITING/${e.editor}` : e.mode === "KNOCKOUT" && e.two_guides ? "KNOCKOUT/2 guides" : e.mode);
    if (!e.backfilled) bump(row.countries, e.country ?? "unknown");
    if (e.visitor) {
      const v = `${e.day} ${e.visitor}`;
      if (!row.seen.has(v)) {
        row.seen.add(v);
        row.visitor_days++;
        bump(row.visitor_days_by_country, e.country ?? "unknown");
      }
    }
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, { seen: _seen, ...row }]) => row);
}
