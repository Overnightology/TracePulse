import { describe, expect, it } from "vitest";
import { baseAt, cutBefore, hash, mixedAt, outcomeOf, secondAt, shiftName } from "../src/features/new-analysis/logoScene";

describe("masthead logo trace", () => {
  it("draws the same bases every time", () => {
    const first = Array.from({ length: 40 }, (_, i) => baseAt(i)).join("");
    const again = Array.from({ length: 40 }, (_, i) => baseAt(i)).join("");
    expect(first).toBe(again);
    expect(first).toMatch(/^[ACGT]+$/);
    expect(new Set(first).size).toBe(4);
    for (let i = -50; i < 500; i++) expect(hash(i)).toBeGreaterThanOrEqual(0), expect(hash(i)).toBeLessThan(1);
  });

  it("alternates clean and mixed stretches, and a mixed peak has two different bases", () => {
    expect(mixedAt(0)).toBe(false);
    expect(mixedAt(13)).toBe(false);
    expect(mixedAt(14)).toBe(true);
    expect(mixedAt(28)).toBe(false);
    for (let i = 0; i < 200; i++) expect(secondAt(i)).not.toBe(baseAt(i));
  });

  it("puts a cut line only where a clean stretch turns mixed", () => {
    const cuts = Array.from({ length: 60 }, (_, i) => i).filter(cutBefore);
    expect(cuts).toEqual([14, 42]);
  });

  it("gives each edited stretch a pool's outcome whose shares add up to one", () => {
    for (let k = 0; k < 40; k++) {
      const shares = [...outcomeOf(k).values()];
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
      expect(shares.every((v) => v > 0)).toBe(true);
      expect(outcomeOf(k).get(0)).toBeLessThan(0.25);
    }
    expect(new Set(Array.from({ length: 20 }, (_, k) => [...outcomeOf(k).keys()][1])).size).toBeGreaterThan(2);
  });

  it("names indel sizes as the results page does", () => {
    expect(shiftName(-1)).toBe("\u22121 del");
    expect(shiftName(2)).toBe("+2 ins");
    expect(shiftName(0)).toBe("Unedited");
  });
});
