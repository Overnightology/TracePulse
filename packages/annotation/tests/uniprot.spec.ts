import { describe, expect, it, vi } from "vitest";
import { UniProtClient } from "../src/uniprot.js";

describe("UniProt domain retrieval", () => {
  const client = new UniProtClient({ forceOffline: true });

  it("should retrieve protein annotation for ELANE (P08246)", async () => {
    const record = await client.getProteinDomains("P08246");
    expect(record).toBeDefined();
    expect(record.accession).toBe("P08246");
    expect(record.geneSymbol).toBe("ELANE");
    expect(record.length).toBe(267);
    expect(record.sequence.length).toBe(267);
  });

  it("should retrieve ELANE via symbol alias", async () => {
    const record = await client.getProteinDomains("ELANE");
    expect(record).toBeDefined();
    expect(record.accession).toBe("P08246");
    expect(record.geneSymbol).toBe("ELANE");
  });

  it("should extract the catalytic domain", async () => {
    const record = await client.getProteinDomains("P08246");
    expect(record.domains).toHaveLength(1);

    const peptidase = record.domains[0];
    expect(peptidase.description).toBe("Peptidase S1");
    expect(peptidase.start).toBe(30);
    expect(peptidase.end).toBe(247);
  });

  it("should extract the signal peptide, propeptide and mature chain", async () => {
    const record = await client.getProteinDomains("P08246");
    const byType = (type: string) => record.features.filter((f) => f.type === type);

    expect(byType("Signal")[0]).toMatchObject({ start: 1, end: 27 });
    expect(byType("Propeptide")[0]).toMatchObject({ start: 28, end: 29 });
    expect(byType("Chain")[0]).toMatchObject({ description: "Neutrophil elastase", start: 30, end: 267 });
  });

  it("should extract the catalytic triad and the disulfide bonds", async () => {
    const record = await client.getProteinDomains("P08246");

    const activeSites = record.features.filter((f) => f.type === "Active site").map((f) => f.start);
    expect(activeSites).toEqual([70, 117, 202]);

    const disulfides = record.features.filter((f) => f.type === "Disulfide bond");
    expect(disulfides.length).toBeGreaterThanOrEqual(3);
    expect(disulfides[0]).toMatchObject({ start: 55, end: 71 });
  });

  it("should map residue coordinates to overlapping protein features", async () => {
    const record = await client.getProteinDomains("P08246");

    // Residue 70: the first residue of the catalytic triad, inside the peptidase domain
    const feats70 = client.mapResidueToFeatures(record, 70);
    const featTypes70 = feats70.map((f) => f.description || f.type);
    expect(featTypes70).toContain("Peptidase S1");
    expect(featTypes70).toContain("Charge relay system");

    // Residue 250: in the mature chain but past the end of the catalytic domain
    const feats250 = client.mapResidueToFeatures(record, 250);
    expect(feats250.map((f) => f.description || f.type)).toEqual(["Neutrophil elastase"]);
  });

  it("should accurately assess domain disruption for an exon 2 frameshift knockout", async () => {
    const record = await client.getProteinDomains("P08246");

    // Cut at residue 60, premature stop at residue 90
    const assessment = client.assessDomainDisruption(record, 60, 90);

    expect(assessment.cut_residue_index).toBe(60);
    expect(assessment.ptc_residue_index).toBe(90);

    // The stop lands inside the catalytic domain, so the protease is lost
    expect(assessment.disrupted_domains.map((d) => d.description)).toContain("Peptidase S1");
    expect(assessment.retained_domains).toHaveLength(0);

    expect(assessment.summary).toContain("Premature termination at residue 90");
    expect(assessment.summary).toContain("Peptidase S1");
  });

  it("should handle in-frame edit without premature truncation", async () => {
    const record = await client.getProteinDomains("P08246");
    const assessment = client.assessDomainDisruption(record, 60, null);

    expect(assessment.ptc_residue_index).toBeNull();
    expect(assessment.lost_motifs).toHaveLength(0);
    expect(assessment.summary).toContain("In-frame modification at residue 60");
  });
});

describe("UniProt accession validation", () => {
  it("never puts an injected path/query into the live REST call", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const client = new UniProtClient({ forceOffline: false, maxRetries: 0 });
      for (const bad of ["../uniprotkb/search?x", "P08246?fields=x", "P08246/../x", "x#y"]) {
        await expect(client.getProteinDomains(bad)).rejects.toThrow();
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
