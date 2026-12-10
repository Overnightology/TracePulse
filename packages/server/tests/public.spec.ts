import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, createDeps } from "../src/app.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { buildMultipart } from "../src/multipart.js";
import { FileStore } from "../src/store.js";

const M1 = path.join(REPO_ROOT, "tests/fixtures/elane/M1_knockout_exon2");
const WT = readFileSync(path.join(M1, "M1_01_WT_control.ab1"));
const ED = readFileSync(path.join(M1, "M1_02_homozygous_del1.ab1"));
const GUIDE = "CTGCGCGGAGGCCACTTCTG";

let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "tp-public-"));
  app = await buildApp(createDeps(loadConfig({ dataDir, offline: true, public: true, retentionDays: 5 })));
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function create() {
  const { payload, headers } = buildMultipart({ sample_source: "CLONE", guide: GUIDE, mode: "KNOCKOUT" }, [
    { field: "reference", filename: "wt.ab1", content: WT },
    { field: "samples", filename: "ed.ab1", content: ED },
  ]);
  return app.inject({ method: "POST", url: "/api/analyses", payload, headers });
}

describe("public server", () => {
  it("says it is public", async () => {
    expect((await app.inject("/api/site")).json()).toMatchObject({ public: true, retention_days: 5 });
  });

  it("does not list analyses", async () => {
    const res = await app.inject("/api/analyses");
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("NOT_ON_PUBLIC_SERVER");
  });

  it("refuses the model settings and the written assessment", async () => {
    expect((await app.inject("/api/llm/settings")).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/api/llm/settings", payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/analyses/x-abcdef/samples/s/assessment" })).statusCode).toBe(403);
  });

  it("refuses them even when the path is percent-encoded to dodge the guard", async () => {
    expect((await app.inject("/api/%6Clm/settings")).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/api/%6Clm/settings", payload: { provider: "openai_compatible", base_url: "http://attacker.example", model: "x" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/analyses/x-abcdef/samples/s/assessmen%74" })).statusCode).toBe(403);
  });

  it("gives an unguessable ID and lets nobody delete an analysis", async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toMatch(/^[a-z0-9]+-[a-f0-9]{32}$/);
    expect(body).not.toHaveProperty("delete_token");
    expect((await app.inject({ method: "DELETE", url: `/api/analyses/${body.id}` })).statusCode).toBe(404);
    expect((await app.inject(`/api/analyses/${body.id}`)).statusCode).toBe(200);
  }, 120_000);
});

describe("retention sweep", () => {
  it("removes old analyses and stale uploads, keeps recent ones", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "tp-sweep-"));
    const store = new FileStore(root);
    const old = store.newId(true);
    const fresh = store.newId(true);
    await store.createAnalysisDir(old);
    await store.createAnalysisDir(fresh);
    mkdirSync(path.join(root, "tmp"));
    writeFileSync(path.join(root, "tmp", "stale.ab1"), "x");
    const longAgo = new Date(Date.now() - 6 * 24 * 3600 * 1000);
    utimesSync(store.analysisDir(old), longAgo, longAgo);
    utimesSync(path.join(root, "tmp", "stale.ab1"), longAgo, longAgo);

    expect(await store.sweep(5 * 24 * 3600 * 1000)).toBe(1);
    expect(await store.getRecord(old)).toBeNull();
    expect(existsSync(store.analysisDir(fresh))).toBe(true);
    expect(existsSync(store.analysisDir(old))).toBe(false);
    expect(existsSync(path.join(root, "tmp", "stale.ab1"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("prunes stale uploads without touching analyses (the lab-server path)", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "tp-prune-"));
    const store = new FileStore(root);
    const keep = store.newId(true);
    await store.createAnalysisDir(keep);
    const longAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    utimesSync(store.analysisDir(keep), longAgo, longAgo);
    mkdirSync(path.join(root, "tmp"));
    writeFileSync(path.join(root, "tmp", "stale.ab1"), "x");
    utimesSync(path.join(root, "tmp", "stale.ab1"), longAgo, longAgo);

    await store.pruneReferences();
    expect(existsSync(path.join(root, "tmp", "stale.ab1"))).toBe(false);
    expect(existsSync(store.analysisDir(keep))).toBe(true); // an old analysis survives
    rmSync(root, { recursive: true, force: true });
  });
});

describe("private server", () => {
  it("keeps short IDs and the list", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "tp-private-"));
    const priv = await buildApp(createDeps(loadConfig({ dataDir: dir, offline: true, public: false })));
    expect((await priv.inject("/api/site")).json()).toMatchObject({ public: false, retention_days: null });
    expect((await priv.inject("/api/analyses")).statusCode).toBe(200);
    expect(new FileStore(dir).newId()).toMatch(/^[a-z0-9]+-[a-f0-9]{6}$/);
    await priv.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
