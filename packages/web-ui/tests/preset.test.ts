import { describe, expect, it } from "vitest";
import { presetFromAnalysis } from "../src/features/new-analysis/preset";
import { koRecord } from "./fixtures";

const file = (name: string) => new File(["ABIF"], name);

describe("presetFromAnalysis", () => {
  it("maps an earlier analysis and its files onto the form", () => {
    const record = { ...koRecord, settings: { ...koRecord.settings, guide2: null, cell_line: "HAP1", locus_copies: 3, uniprot: "P08246" } };
    const p = presetFromAnalysis(record, [
      { role: "reference", file: file("wt.ab1") },
      { role: "reference_reverse", file: file("wt_R.ab1") },
      { role: "sample", file: file("c1.ab1") },
      { role: "sample", file: file("c2.ab1") },
    ]);
    expect(p.mode).toBe(koRecord.mode);
    expect(p.reference?.name).toBe("wt.ab1");
    expect(p.reverseReference?.name).toBe("wt_R.ab1");
    expect(p.samples.map((f) => f.name)).toEqual(["c1.ab1", "c2.ab1"]);
    expect(p.guide).toBe(koRecord.settings.guide);
    expect(p.guide2).toBe("");
    expect(p.cellLine).toBe("HAP1");
    expect(p.locusCopies).toBe("3");
    expect(p.uniprot).toBe("P08246");
    expect(p.name).toBe(koRecord.name);
  });

  it("leaves the reference empty when it was not kept", () => {
    expect(presetFromAnalysis(koRecord, [{ role: "sample", file: file("c1.ab1") }]).reference).toBeNull();
  });
});
