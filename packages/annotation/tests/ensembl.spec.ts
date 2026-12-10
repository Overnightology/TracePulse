import { describe, expect, it, vi } from "vitest";
import { EnsemblClient } from "../src/ensembl.js";

describe("Ensembl exon structure retrieval", () => {
  const client = new EnsemblClient({ forceOffline: true });

  it("should retrieve transcript structure for ELANE (ENST00000263621)", async () => {
    const transcript = await client.getTranscriptStructure("ENST00000263621");
    expect(transcript).toBeDefined();
    expect(transcript.transcript_id).toBe("ENST00000263621");
    expect(transcript.gene_symbol).toBe("ELANE");
    expect(transcript.gene_id).toBe("ENSG00000197561");
    expect(transcript.chromosome).toBe("19");
    expect(transcript.cdna_length).toBe(909);
    expect(transcript.cds_start).toBe(27);
    expect(transcript.cds_end).toBe(830);
    expect(transcript.cds_length).toBe(804);
    expect(transcript.protein_length).toBe(267);
  });

  it("should retrieve ELANE via symbol lookup alias", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    expect(transcript).toBeDefined();
    expect(transcript.gene_symbol).toBe("ELANE");
    expect(transcript.exons).toHaveLength(5);
  });

  it("should have correct exon boundaries for all 5 exons", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    expect(transcript.exons).toHaveLength(5);

    const expectedExons = [
      { num: 1, start: 1, end: 93, len: 93 },
      { num: 2, start: 94, end: 250, len: 157 },
      { num: 3, start: 251, end: 392, len: 142 },
      { num: 4, start: 393, end: 623, len: 231 },
      { num: 5, start: 624, end: 909, len: 286 },
    ];

    for (let i = 0; i < expectedExons.length; i++) {
      const exp = expectedExons[i];
      const exon = transcript.exons[i];
      expect(exon.exon_number).toBe(exp.num);
      expect(exon.cdna_start).toBe(exp.start);
      expect(exon.cdna_end).toBe(exp.end);
      expect(exon.length).toBe(exp.len);
    }
  });

  it("should have correct downstream exon junctions with last junction at 623", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    expect(transcript.exon_junctions_cdna).toEqual([93, 250, 392, 623]);
    expect(transcript.last_exon_junction_cdna).toBe(623);
  });

  it("should correctly map cDNA coordinates to enclosing exons", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");

    // cDNA 40 -> Exon 1
    const m1 = client.mapCdnaToExon(transcript, 40);
    expect(m1.exon_number).toBe(1);
    expect(m1.offset_in_exon).toBe(40);
    expect(m1.is_first_exon).toBe(true);
    expect(m1.is_last_exon).toBe(false);

    // cDNA 200 -> Exon 2
    const m2 = client.mapCdnaToExon(transcript, 200);
    expect(m2.exon_number).toBe(2);
    expect(m2.offset_in_exon).toBe(200 - 94 + 1);

    // cDNA 300 (Cas9 cleavage site) -> Exon 3
    const m3 = client.mapCdnaToExon(transcript, 300);
    expect(m3.exon_number).toBe(3);
    expect(m3.offset_in_exon).toBe(300 - 251 + 1); // 50
    expect(m3.distance_to_downstream_junction).toBe(392 - 300); // 92 nt
    expect(m3.distance_to_last_junction).toBe(623 - 300); // 323 nt

    // cDNA 700 -> Exon 5 (terminal exon)
    const m5 = client.mapCdnaToExon(transcript, 700);
    expect(m5.exon_number).toBe(5);
    expect(m5.is_last_exon).toBe(true);
    expect(m5.distance_to_downstream_junction).toBeNull();
    expect(m5.distance_to_last_junction).toBe(623 - 700); // -77 nt
  });

  it("should calculate distance to last exon-exon junction accurately", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    expect(client.calculateDistanceToLastJunction(transcript, 300)).toBe(323);
    expect(client.calculateDistanceToLastJunction(transcript, 568)).toBe(55);
    expect(client.calculateDistanceToLastJunction(transcript, 573)).toBe(50);
    expect(client.calculateDistanceToLastJunction(transcript, 623)).toBe(0);
    expect(client.calculateDistanceToLastJunction(transcript, 700)).toBe(-77);
  });

  it("should return downstream junctions after a cDNA position", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    const downstream = client.getDownstreamJunctions(transcript, 300);
    expect(downstream).toEqual([392, 623]);
  });

  it("should throw RangeError when coordinate is out of transcript bounds", async () => {
    const transcript = await client.getTranscriptStructure("ELANE");
    expect(() => client.mapCdnaToExon(transcript, 0)).toThrow(RangeError);
    expect(() => client.mapCdnaToExon(transcript, 1000)).toThrow(RangeError);
  });

  it("should throw informative error for unknown transcript", async () => {
    await expect(client.getTranscriptStructure("NONEXISTENT_GENE_12345")).rejects.toThrow();
  });
});

describe("Ensembl id routing", () => {
  it("looks a transcript id up via lookup/id, then resolves to its parent gene", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: RequestInfo | URL) => {
      const url = String(u);
      urls.push(url);
      // The transcript lookup returns a Transcript whose Parent is just the gene id string.
      if (url.includes("/lookup/id/ENST00000263621")) {
        return new Response(JSON.stringify({ object_type: "Transcript", Parent: "ENSG00000197561" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }));
    try {
      const client = new EnsemblClient({ forceOffline: false });
      await client.getGeneTranscripts("ENST00000263621").catch(() => {});
    } finally {
      vi.unstubAllGlobals();
    }
    expect(urls[0]).toContain("/lookup/id/ENST00000263621"); // not /lookup/symbol/, which 400s on an ENST
    expect(urls[0]).not.toContain("/lookup/symbol/");
    expect(urls[1]).toContain("/lookup/id/ENSG00000197561"); // resolved to the parent gene
  });
});
