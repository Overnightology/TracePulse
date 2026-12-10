import { describe, expect, it } from "vitest";
import { getSpecies, SPECIES, STABLE_GENE_ID, STABLE_TRANSCRIPT_ID } from "../src/species.js";

describe("species", () => {
  it("finds a listed species and falls back to human", () => {
    expect(getSpecies("mus_musculus").label).toBe("Mouse");
    expect(getSpecies(" Danio_Rerio ").assembly).toBe("GRCz11");
    expect(getSpecies(null).id).toBe("homo_sapiens");
    expect(getSpecies("").id).toBe("homo_sapiens");
    expect(getSpecies("pan_troglodytes").id).toBe("homo_sapiens");
  });

  it("keeps ClinVar and DepMap to human", () => {
    expect(SPECIES.filter((s) => s.clinvar || s.depmap).map((s) => s.id)).toEqual(["homo_sapiens"]);
  });

  it("recognises stable IDs of every species and not gene symbols", () => {
    for (const id of ["ENST00000263621", "ENSMUST00000019281", "ENSDART00000011111.5", "ENSRNOT00000001"]) {
      expect(STABLE_TRANSCRIPT_ID.test(id)).toBe(true);
    }
    for (const id of ["ENSG00000197561", "ENSMUSG00000004609", "ENSDARG00000011111"]) {
      expect(STABLE_GENE_ID.test(id)).toBe(true);
      expect(STABLE_TRANSCRIPT_ID.test(id)).toBe(false);
    }
    for (const symbol of ["ENSA", "ENTPD1", "Elane", "elane"]) {
      expect(STABLE_TRANSCRIPT_ID.test(symbol) || STABLE_GENE_ID.test(symbol)).toBe(false);
    }
  });
});
