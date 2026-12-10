import { describe, expect, it } from "vitest";
import { ntClass, pct, shiftLabel, unedited } from "../src/lib/format";

describe("format", () => {
  it("formats percentages", () => {
    expect(pct(0.8013)).toBe("80.1%");
    expect(pct(null)).toBe("–");
  });
  it("labels indel shifts", () => {
    expect(shiftLabel("-3")).toBe("−3 del");
    expect(shiftLabel("+1")).toBe("+1 ins");
    expect(shiftLabel("WT")).toBe("Unedited");
    expect(shiftLabel("HDR")).toBe("HDR");
  });
  it("reads unedited fraction and nucleotide classes", () => {
    expect(unedited({ "0": 0.03, "-1": 0.5 })).toBe(0.03);
    expect(ntClass("g")).toBe("g");
    expect(ntClass("-")).toBe("n");
  });
});
