import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { EngineError, runEngine, setEngineConcurrency, setEngineQueueCap } from "../src/python.js";

const REF = path.join(REPO_ROOT, "tests/fixtures/elane/M1_knockout_exon2/M1_01_WT_control.ab1");

describe("runEngine", () => {
  const config = loadConfig();

  it("returns parsed JSON on success", async () => {
    const out = await runEngine(config, ["guide", "--reference", REF, "--guide", "CTGCGCGGAGGCCACTTCTG"]);
    expect(out.guide_hit.cut_index).toBe(170);
  });

  it("maps engine error codes to HTTP statuses", async () => {
    const err = await runEngine(config, ["guide", "--reference", REF, "--guide", "ACGTACGTACGTACGTACGT"]).catch((e) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect(err.code).toBe("GUIDE_NOT_FOUND");
    expect(err.status).toBe(422);
  });

  it("reports a missing Python binary clearly", async () => {
    const err = await runEngine({ ...config, python: "/nonexistent/python" }, ["guide"]).catch((e) => e);
    expect(err.code).toBe("ENGINE_UNAVAILABLE");
  });

  it("turns callers away with 503 when the queue is full instead of enqueuing forever", async () => {
    // One slot, one queue place: the first run holds the slot, the second waits, the third is turned away.
    const G = ["guide", "--reference", REF, "--guide=CTGCGCGGAGGCCACTTCTG"];
    setEngineConcurrency(1);
    setEngineQueueCap(1);
    try {
      const running = runEngine(config, G);
      const queued = runEngine(config, G);
      const err = await runEngine(config, G).catch((e) => e);
      expect(err).toBeInstanceOf(EngineError);
      expect(err.code).toBe("ENGINE_BUSY");
      expect(err.status).toBe(503);
      await Promise.all([running, queued]);
    } finally {
      setEngineConcurrency(0); // back to unbounded for the other tests
      setEngineQueueCap(Infinity);
    }
  });
});
