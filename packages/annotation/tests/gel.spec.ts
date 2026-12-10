import { describe, expect, it } from "vitest";
import { gelResolution, migration, simulateAgaroseGel } from "../src/gel.js";

describe("simulateAgaroseGel", () => {
  it("merges small indels into the WT band", () => {
    expect(simulateAgaroseGel(400, { "0": 0.5, "-1": 0.3, "+1": 0.2 })).toEqual([{ size_bp: 400, fraction: 1, label: "+1, WT, -1" }]);
  });

  it("separates an excision band and drops traces", () => {
    const bands = simulateAgaroseGel(480, { "0": 0.35, "-100": 0.6, "-3": 0.04, "-7": 0.01 });
    expect(bands.map((b) => b.size_bp)).toEqual([480, 380]);
    expect(bands[0].label).toBe("WT, -3");
    expect(bands[1]).toMatchObject({ fraction: 0.606, label: "-100" });
  });
});

describe("gel geometry", () => {
  it("resolves about 3% of the size", () => {
    expect(gelResolution(100)).toBe(8);
    expect(gelResolution(1000)).toBe(30);
  });
  it("runs small fragments further", () => {
    expect(migration(2000)).toBe(0);
    expect(migration(50)).toBe(1);
    expect(migration(200)).toBeGreaterThan(migration(500));
  });
});
