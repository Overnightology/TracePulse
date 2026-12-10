import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, createDeps } from "../src/app.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import type { JobStatus } from "../src/contract.js";
import { JobRegistry } from "../src/jobs.js";
import { buildMultipart } from "../src/multipart.js";

const M1 = path.join(REPO_ROOT, "tests/fixtures/elane/M1_knockout_exon2");
const WT = readFileSync(path.join(M1, "M1_01_WT_control.ab1"));
const ED = readFileSync(path.join(M1, "M1_02_homozygous_del1.ab1"));
const GUIDE = "CTGCGCGGAGGCCACTTCTG";

let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "tp-jobs-"));
  app = await buildApp(createDeps(loadConfig({ dataDir, offline: true })));
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function create(fields: Record<string, string>, background = true) {
  const { payload, headers } = buildMultipart({ sample_source: "CLONE", mode: "KNOCKOUT", ...fields }, [
    { field: "reference", filename: "wt.ab1", content: WT },
    { field: "samples", filename: "ed.ab1", content: ED },
  ]);
  return app.inject({
    method: "POST",
    url: "/api/analyses",
    payload,
    headers: background ? { ...headers, prefer: "respond-async" } : headers,
  });
}

/** Asks for the status until the job is no longer running, and returns every answer on the way. */
async function follow(id: string): Promise<JobStatus[]> {
  const seen: JobStatus[] = [];
  for (let i = 0; i < 600; i++) {
    const job: JobStatus = (await app.inject(`/api/analyses/${id}/status`)).json();
    seen.push(job);
    if (job.status !== "running") return seen;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the job did not finish");
}

describe("an analysis run in the background", () => {
  it("answers at once with the ID, reports its stage and ends as a saved analysis", async () => {
    const res = await create({ guide: GUIDE });
    expect(res.statusCode).toBe(202);
    const { id, status } = res.json();
    expect(status).toBe("running");
    // Answered before the engine has run: nothing is saved yet
    expect((await app.inject(`/api/analyses/${id}`)).statusCode).toBe(404);

    const seen = await follow(id);
    expect(seen[0]).toMatchObject({ status: "running", stage: "engine" });
    expect(seen.at(-1)).toEqual({ status: "done", stage: null });
    const record = (await app.inject(`/api/analyses/${id}`)).json();
    expect(record.samples).toHaveLength(1);
  }, 120_000);

  it("reports a failed run with the error the request would have had, and leaves nothing behind", async () => {
    const res = await create({ guide: "ACGTACGTACGTACGTACGT" });
    expect(res.statusCode).toBe(202);
    const { id } = res.json();
    const last = (await follow(id)).at(-1)!;
    expect(last.status).toBe("failed");
    expect(last.error).toMatchObject({ status: 422, code: "GUIDE_NOT_FOUND" });
    expect(existsSync(path.join(dataDir, "analyses", id))).toBe(false);
  }, 120_000);

  it("refuses a request that cannot run before starting anything", async () => {
    const res = await create({ guide: GUIDE, mode: "HDR" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("MISSING_FIELD");
  });

  it("still waits for the result when the request does not ask for the background", async () => {
    const res = await create({ guide: GUIDE }, false);
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    // A saved analysis is done, though no job was ever registered for it
    expect((await app.inject(`/api/analyses/${id}/status`)).json()).toEqual({ status: "done", stage: null });
  }, 120_000);

  it("does not know an analysis that was never started", async () => {
    const res = await app.inject("/api/analyses/abc-123456/status");
    expect(res.statusCode).toBe(404);
  });
});

describe("JobRegistry", () => {
  it("follows a job through its stages and forgets it an hour after it ends", () => {
    const jobs = new JobRegistry();
    jobs.start("a");
    jobs.stage("a", "samples");
    expect(jobs.get("a")).toEqual({ status: "running", stage: "samples" });
    jobs.fail("a", { status: 422, code: "GUIDE_NOT_FOUND", message: "no" }, 1000);
    // A stage reported late does not bring a failed job back
    jobs.stage("a", "saving");
    expect(jobs.get("a")).toEqual({ status: "failed", stage: null, error: { status: 422, code: "GUIDE_NOT_FOUND", message: "no" } });
    jobs.prune(1000 + 3599 * 1000);
    expect(jobs.get("a")).not.toBeNull();
    jobs.prune(1000 + 3601 * 1000);
    expect(jobs.get("a")).toBeNull();
  });
});
