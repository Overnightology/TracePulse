/**
 * Predicted protein structures: AlphaFold DB models by UniProt accession, and ESMFold
 * predictions for sequences AlphaFold DB does not cover (e.g. edited proteins).
 */

const USER_AGENT = "TracePulse/2 (Sanger CRISPR analysis)";

export interface PredictedStructure {
  id: string;
  source: "AlphaFold" | "ESMFold";
  model_url: string | null;  // mmCIF (AlphaFold); null for ESMFold, whose model is in pdb_data
  pdb_data: string | null;   // PDB text (ESMFold only)
  plddt: number[];           // per-residue confidence 0-100, index 0 = residue 1
  mean_plddt: number;
}

export interface StructureClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  foldTimeoutMs?: number;  // ESMFold folds on request, so it gets longer than the lookups
  alphafoldUrl?: string;
  esmfoldUrl?: string;
}

/** Per-residue pLDDT from the CA B-factors of a PDB file, scaled to 0-100. */
export function plddtFromPdb(pdb: string): number[] {
  const values: number[] = [];
  for (const line of pdb.split(/\r?\n/)) {
    if (!line.startsWith("ATOM") || line.slice(12, 16).trim() !== "CA") continue;
    values.push(Number(line.slice(60, 66)));
  }
  // ESMFold writes confidence as 0-1, AlphaFold as 0-100
  const scale = values.length > 0 && Math.max(...values) <= 1 ? 100 : 1;
  return values.map((v) => Math.round(v * scale * 100) / 100);
}

/** Rewrites ESMFold's 0-1 B-factors as 0-100 so AlphaFold pLDDT colouring applies unchanged. */
export function scalePdbConfidence(pdb: string): string {
  const lines = pdb.split(/\r?\n/);
  const atoms = lines.filter((l) => l.startsWith("ATOM") || l.startsWith("HETATM"));
  if (atoms.length === 0 || Math.max(...atoms.map((l) => Number(l.slice(60, 66)))) > 1) return pdb;
  return lines
    .map((l) => (l.startsWith("ATOM") || l.startsWith("HETATM") ? l.slice(0, 60) + (Number(l.slice(60, 66)) * 100).toFixed(2).padStart(6) + l.slice(66) : l))
    .join("\n");
}

export const meanPlddt = (plddt: number[]): number =>
  plddt.length === 0 ? 0 : Math.round((plddt.reduce((a, b) => a + b, 0) / plddt.length) * 100) / 100;

/** AlphaFold's confidence bands. */
export function plddtBand(score: number): "VERY_HIGH" | "CONFIDENT" | "LOW" | "VERY_LOW" {
  if (score > 90) return "VERY_HIGH";
  if (score > 70) return "CONFIDENT";
  if (score > 50) return "LOW";
  return "VERY_LOW";
}

export class StructureClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly foldTimeoutMs: number;
  private readonly alphafoldUrl: string;
  private readonly esmfoldUrl: string;
  private readonly cache = new Map<string, PredictedStructure | null>();

  constructor(options: StructureClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.foldTimeoutMs = options.foldTimeoutMs ?? 60000;
    this.alphafoldUrl = options.alphafoldUrl ?? "https://alphafold.ebi.ac.uk";
    this.esmfoldUrl = options.esmfoldUrl ?? "https://api.esmatlas.com/foldSequence/v1/pdb/";
  }

  private async request(url: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // AlphaFold DB rejects requests without a descriptive User-Agent
      const resp = await fetch(url, { ...init, signal: controller.signal, headers: { "User-Agent": USER_AGENT, ...init.headers } });
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`Structure request failed with HTTP ${resp.status}`);
      return resp;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Latest AlphaFold DB model for a UniProt accession, with per-residue pLDDT; null if there is none. */
  public async getAlphaFoldStructure(uniprotId: string): Promise<PredictedStructure | null> {
    if (this.forceOffline || !/^[A-Z0-9-]{6,10}$/i.test(uniprotId)) return null;
    const key = `af:${uniprotId}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const listing = await this.request(`${this.alphafoldUrl}/api/prediction/${encodeURIComponent(uniprotId)}`);
    const entry = listing ? ((await listing.json()) as any[])[0] : null;
    let result: PredictedStructure | null = null;
    if (entry?.cifUrl) {
      let plddt: number[] = [];
      if (entry.plddtDocUrl) {
        const doc = await this.request(entry.plddtDocUrl);
        const body: any = doc ? await doc.json() : null;
        plddt = Array.isArray(body?.confidenceScore) ? body.confidenceScore.map(Number) : [];
      }
      result = {
        id: String(entry.entryId ?? entry.modelEntityId ?? uniprotId),
        source: "AlphaFold",
        model_url: entry.cifUrl,
        pdb_data: null,
        plddt,
        mean_plddt: typeof entry.globalMetricValue === "number" ? entry.globalMetricValue : meanPlddt(plddt),
      };
    }
    this.cache.set(key, result);
    return result;
  }

  /** ESMFold prediction for a protein sequence (the public API accepts up to 400 residues). */
  public async getEsmFoldStructure(sequence: string): Promise<PredictedStructure | null> {
    const seq = sequence.replace(/\s+/g, "").toUpperCase().replace(/\*$/, "");
    if (this.forceOffline || !seq) return null;
    if (!/^[ACDEFGHIKLMNPQRSTVWY]+$/.test(seq)) throw new Error("ESMFold needs a protein sequence of standard amino acids");
    if (seq.length > 400) throw new Error(`ESMFold accepts up to 400 residues; got ${seq.length}`);
    const key = `esm:${seq}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const resp = await this.request(this.esmfoldUrl, { method: "POST", body: seq }, this.foldTimeoutMs);
    const pdb = scalePdbConfidence(resp ? await resp.text() : "");
    const plddt = plddtFromPdb(pdb);
    const result: PredictedStructure | null = plddt.length
      ? { id: `ESMFold-${seq.length}aa`, source: "ESMFold", model_url: null, pdb_data: pdb, plddt, mean_plddt: meanPlddt(plddt) }
      : null;
    this.cache.set(key, result);
    return result;
  }
}
