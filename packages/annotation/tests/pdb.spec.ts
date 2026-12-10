import { afterEach, describe, expect, it, vi } from "vitest";
import { PdbClient, parsePdbFasta } from "../src/pdb.js";

const FASTA = ">5IHB_1|Chains A, B|Myeloid cell surface antigen ELANE|Homo sapiens (9606)\nDPNFWLQVQESVTVQEGLCVLVPCTFFHPIPYYDKNSPVHGYWFREGAIISRDSPVATNKLDQEVQEETQGRFRLLGDPSRNNCSLSIVDARRRDNGSYFFRMERGSTKYSYKSPQLSVHVTDLTHRPKILIPGTLEPGHSKNLTCSVSWACEQGTPPIFSWLSAAPTSLGPRTTHSSVLIITPRPQDHGTNLTCQVKFAGAGVTTERTIQLNVTYVPQNPTTGIFPGDGSGKQETRAGVVH\n>5IHB_2|Chain C|Sialic acid|\nXX\n";

describe("PDB", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("parses RCSB FASTA", () => {
    const entities = parsePdbFasta(FASTA);
    expect(entities).toHaveLength(2);
    expect(entities[0]).toMatchObject({ pdb_id: "5IHB", entity_id: "1", chains: ["A", "B"], organism: "Homo sapiens (9606)" });
    expect(entities[0].sequence.startsWith("DPNFWLQV")).toBe(true);
  });

  it("searches structures by UniProt accession", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result_set: [{ identifier: "5IHB" }, { identifier: "6D48" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await new PdbClient().findStructures("P08246")).toEqual(["5IHB", "6D48"]);
    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(JSON.stringify(body)).toContain("P08246");
  });

  it("returns no structures when offline", async () => {
    expect(await new PdbClient({ forceOffline: true }).findStructures("P08246")).toEqual([]);
  });
});
