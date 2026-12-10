import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp, createDeps } from "../src/app.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { buildMultipart } from "../src/multipart.js";
import { backfillEvents } from "../src/usage-report.js";
import { parseUsage, summarize, usageFile, UsageLog, type UsageEvent } from "../src/usage.js";

const EXAMPLES = path.join(REPO_ROOT, "packages/web-ui/public/examples");
const M1 = path.join(EXAMPLES, "M1_knockout_exon2");
const EXAMPLE_READ = path.join(M1, "M1_02_homozygous_del1.ab1");
const OWN_READ = path.join(REPO_ROOT, "packages/server/package.json"); // any file that is not an example
const GEO = "/usr/share/GeoIP/GeoLite2-Country.mmdb";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "tp-usage-"));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const run = (over: Partial<Parameters<UsageLog["record"]>[0]> = {}) => ({
  ip: "203.0.113.7",
  mode: "KNOCKOUT",
  editor: null,
  twoGuides: false,
  sampleFiles: [EXAMPLE_READ],
  reverse: false,
  ok: true,
  ...over,
});

describe("usage log", () => {
  it("writes the day, the kind of run and a token, and never the address", async () => {
    const dataDir = tmp();
    const log = new UsageLog({ dataDir, instance: "public", version: "2.0.1", examplesDir: EXAMPLES, now: () => new Date("2026-11-13T22:10:00Z") });
    await log.record(run({ mode: "BASE_EDITING", editor: "ABE" }));
    const text = readFileSync(usageFile(dataDir), "utf-8");
    expect(text).not.toContain("203.0.113");
    const [e] = parseUsage(text);
    expect(e).toMatchObject({ day: "2026-11-13", instance: "public", version: "2.0.1", mode: "BASE_EDITING", editor: "ABE", samples: 1, example: true, country: null, ok: true });
    expect(e.visitor).toMatch(/^[a-f0-9]{12}$/);
    expect(Object.keys(e).sort()).toEqual(["country", "day", "editor", "example", "instance", "mode", "ok", "reverse", "samples", "two_guides", "version", "visitor"]);
  });

  it("gives one visitor one token within a day and a new one the next day", async () => {
    const dataDir = tmp();
    let now = new Date("2026-11-13T08:00:00Z");
    const log = new UsageLog({ dataDir, instance: "public", version: "x", now: () => now });
    await log.record(run());
    await log.record(run());
    await log.record(run({ ip: "203.0.113.8" }));
    now = new Date("2026-11-14T08:00:00Z");
    await log.record(run());
    const [a, b, other, nextDay] = parseUsage(readFileSync(usageFile(dataDir), "utf-8"));
    expect(a.visitor).toBe(b.visitor);
    expect(other.visitor).not.toBe(a.visitor);
    expect(nextDay.visitor).not.toBe(a.visitor);
  });

  it("tells own data from the examples, and null without the examples", async () => {
    const dataDir = tmp();
    await new UsageLog({ dataDir, instance: "private", version: "x", examplesDir: EXAMPLES }).record(run({ sampleFiles: [EXAMPLE_READ, OWN_READ] }));
    await new UsageLog({ dataDir, instance: "private", version: "x", examplesDir: path.join(dataDir, "nope") }).record(run());
    const [mixed, unknown] = parseUsage(readFileSync(usageFile(dataDir), "utf-8"));
    expect(mixed.example).toBe(false);
    expect(unknown.example).toBeNull();
  });

  it("does not throw on a bad mode, a bad address or a missing database", async () => {
    const dataDir = tmp();
    const log = new UsageLog({ dataDir, instance: "public", version: "x", geoDb: path.join(dataDir, "missing.mmdb") });
    await log.record(run({ mode: '"; drop', ip: "not an address" }));
    const [e] = parseUsage(readFileSync(usageFile(dataDir), "utf-8"));
    expect(e).toMatchObject({ mode: "OTHER", country: null });
  });

  it.skipIf(!existsSync(GEO))("looks the country up in a MaxMind database", async () => {
    const dataDir = tmp();
    const log = new UsageLog({ dataDir, instance: "public", version: "x", geoDb: GEO });
    await log.record(run({ ip: "194.25.2.129" }));
    await log.record(run({ ip: "2001:4860:4860::8888" }));
    await log.record(run({ ip: "127.0.0.1" }));
    const events = parseUsage(readFileSync(usageFile(dataDir), "utf-8"));
    expect(events.map((e) => e.country)).toEqual(["DE", "US", null]);
  });
});

describe("usage summary", () => {
  const base: UsageEvent = { day: "2026-11-01", instance: "public", version: "x", mode: "KNOCKOUT", editor: null, two_guides: false, samples: 2, reverse: false, example: false, country: "DE", visitor: "aaa", ok: true };
  it("counts runs, visitors per day, modes and countries by month and instance", () => {
    const rows = summarize([
      base,
      { ...base, mode: "BASE_EDITING", editor: "CBE" },
      { ...base, day: "2026-11-02", example: true },
      { ...base, visitor: "bbb", country: "ES", ok: false },
      { ...base, day: "2026-12-01", instance: "private", country: null, visitor: null, backfilled: true },
      { ...base, day: "2026-10-30", two_guides: true },
    ]);
    expect(rows.map((r) => `${r.month} ${r.instance}`)).toEqual(["2026-10 public", "2026-11 public", "2026-12 private"]);
    expect(rows[0].modes).toEqual({ "KNOCKOUT/2 guides": 1 });
    expect(rows[1]).toMatchObject({
      runs: 4, failed: 1, own_data: 3, examples: 1, samples: 8, visitor_days: 3,
      modes: { KNOCKOUT: 3, "BASE_EDITING/CBE": 1 },
      countries: { DE: 3, ES: 1 },
      visitor_days_by_country: { DE: 2, ES: 1 },
    });
    expect(rows[2]).toMatchObject({ runs: 1, visitor_days: 0, countries: {} });
  });
});

describe("usage in the server", () => {
  const send = async (dataDir: string, usage: boolean, sample: string, mode = "KNOCKOUT") => {
    const app = await buildApp(createDeps(loadConfig({ dataDir, offline: true, public: true, usage })));
    const { payload, headers } = buildMultipart({ sample_source: "CLONE", guide: "CTGCGCGGAGGCCACTTCTG", mode }, [
      { field: "reference", filename: "wt.ab1", content: readFileSync(path.join(M1, "M1_01_WT_control.ab1")) },
      { field: "samples", filename: "ed.ab1", content: readFileSync(sample) },
    ]);
    const res = await app.inject({ method: "POST", url: "/api/analyses", payload, headers: { ...headers, "x-real-ip": "203.0.113.7" } });
    await app.close();
    return res;
  };

  it("counts a finished analysis and a failed one, and backfills stored analyses", async () => {
    const dataDir = tmp();
    expect((await send(dataDir, true, EXAMPLE_READ)).statusCode).toBe(201);
    // HDR with no donor is refused after the reads have arrived
    expect((await send(dataDir, true, OWN_READ, "HDR")).statusCode).toBe(400);
    const events = parseUsage(readFileSync(usageFile(dataDir), "utf-8"));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ instance: "public", mode: "KNOCKOUT", samples: 1, example: true, ok: true });
    expect(events[1]).toMatchObject({ mode: "HDR", example: false, ok: false });
    expect(readFileSync(usageFile(dataDir), "utf-8")).not.toContain("134.2");

    const stored = await backfillEvents(dataDir, "public", EXAMPLES);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ mode: "KNOCKOUT", samples: 1, example: true, ok: true, backfilled: true, country: null, visitor: null });
  }, 120_000);

  it("writes nothing when switched off", async () => {
    const dataDir = tmp();
    expect((await send(dataDir, false, EXAMPLE_READ)).statusCode).toBe(201);
    expect(existsSync(usageFile(dataDir))).toBe(false);
  }, 120_000);
});
