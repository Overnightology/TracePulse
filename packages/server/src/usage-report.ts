/**
 * Prints the usage counts (src/usage.ts) per month and instance.
 *
 *   npm run usage                      the data directory's own file
 *   npm run usage -- a.jsonl b.jsonl   several files together (lab and public)
 *   npm run usage -- --json            the same as JSON
 *   npm run usage -- --backfill        first add the analyses already stored in the data
 *                                      directory that the file does not know about (once)
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import type { AnalysisRecord } from "./contract.js";
import { allExamples, exampleHashes, parseUsage, summarize, usageFile, type UsageEvent } from "./usage.js";

/** Stored analyses as usage events; they have no country and no visitor. */
export async function backfillEvents(dataDir: string, instance: "public" | "private", examplesDir: string | null): Promise<UsageEvent[]> {
  const known = await exampleHashes(examplesDir);
  const root = path.join(dataDir, "analyses");
  const out: UsageEvent[] = [];
  for (const id of await fs.readdir(root).catch(() => [] as string[])) {
    try {
      const record = JSON.parse(await fs.readFile(path.join(root, id, "record.json"), "utf-8")) as AnalysisRecord;
      const request = JSON.parse(await fs.readFile(path.join(root, id, "request.json"), "utf-8")) as {
        samples: { path: string }[];
        reverse_reference_path?: string | null;
      };
      // The stored paths are the container's; the files sit in this analysis's uploads/
      const files = request.samples.map((s) => path.join(root, id, "uploads", path.basename(s.path)));
      out.push({
        day: record.created_at.slice(0, 10),
        instance,
        version: record.software?.version ?? "",
        mode: record.mode,
        editor: record.settings.base_editor?.type ?? null,
        two_guides: Boolean(record.settings.guide2),
        samples: files.length,
        reverse: Boolean(request.reverse_reference_path),
        example: await allExamples(files, known),
        country: null,
        visitor: null,
        ok: true,
        backfilled: true,
      });
    } catch {
      // not a finished analysis
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

const counts = (o: Record<string, number>) =>
  Object.entries(o)
    .sort(([, a], [, b]) => b - a)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ") || "-";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const files = args.filter((a) => !a.startsWith("--"));
  const config = loadConfig();
  const own = usageFile(config.dataDir);

  if (flags.has("--backfill")) {
    const existing = parseUsage(await fs.readFile(own, "utf-8").catch(() => ""));
    if (existing.some((e) => e.backfilled)) {
      console.error("Already backfilled; nothing added.");
    } else {
      // Only analyses older than the first counted run: later ones are in the file already
      const first = existing[0]?.day ?? "9999";
      const events = (await backfillEvents(config.dataDir, config.public ? "public" : "private", config.examplesDir)).filter((e) => e.day < first);
      await fs.mkdir(path.dirname(own), { recursive: true });
      const text = [...events, ...existing].map((e) => JSON.stringify(e) + "\n").join("");
      await fs.writeFile(own + ".tmp", text);
      await fs.rename(own + ".tmp", own);
      console.error(`Backfilled ${events.length} stored analyses.`);
    }
  }

  const events: UsageEvent[] = [];
  for (const f of files.length ? files : [own]) events.push(...parseUsage(await fs.readFile(f, "utf-8").catch(() => "")));
  const rows = summarize(events);
  if (flags.has("--json")) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log("No runs counted yet.");
    return;
  }
  for (const r of rows) {
    console.log(`${r.month}  ${r.instance}`);
    console.log(`  runs ${r.runs} (${r.failed} failed), ${r.samples} reads; own data ${r.own_data}, examples ${r.examples}`);
    console.log(`  visitors (distinct per day, summed) ${r.visitor_days}: ${counts(r.visitor_days_by_country)}`);
    console.log(`  modes: ${counts(r.modes)}`);
    console.log(`  runs by country: ${counts(r.countries)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
