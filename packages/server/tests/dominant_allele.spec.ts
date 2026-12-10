/**
 * Which allele the protein structure is predicted for. A prime edit or a knock-in changes
 * bases without changing length, so choosing by length change alone folded a rare indel
 * byproduct and never the edit itself.
 */

import { describe, expect, it } from "vitest";
import { dominantEditedAllele } from "../src/app.js";

const allele = (shift: number, efficiency: number, kind?: string) => ({ shift, efficiency, kind });

describe("the allele a structure is predicted for", () => {
  it("picks the prime edit over a rare indel byproduct", () => {
    const top = dominantEditedAllele([
      allele(0, 0.52, "wild_type"),
      allele(0, 0.46, "templated"),
      allele(8, 0.0098, "indel"),
    ]);
    expect(top).toMatchObject({ kind: "templated", efficiency: 0.46 });
  });

  it("picks the most common indel when there is no templated allele", () => {
    const top = dominantEditedAllele([allele(0, 0.2, "wild_type"), allele(-1, 0.5, "indel"), allele(1, 0.3, "indel")]);
    expect(top).toMatchObject({ shift: -1, efficiency: 0.5 });
  });

  it("never picks the unedited allele, however dominant it is", () => {
    const top = dominantEditedAllele([allele(0, 0.97, "wild_type"), allele(-1, 0.03, "indel")]);
    expect(top).toMatchObject({ shift: -1 });
  });

  it("returns nothing when the sample is unedited", () => {
    expect(dominantEditedAllele([allele(0, 1, "wild_type")])).toBeUndefined();
  });

  it("falls back to the length change for records written before kinds existed", () => {
    const top = dominantEditedAllele([{ shift: 0, efficiency: 0.6 }, { shift: -2, efficiency: 0.4 }]);
    expect(top).toMatchObject({ shift: -2 });
  });
});
