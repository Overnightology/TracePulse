/**
 * RCSB PDB client: structures for a UniProt accession and entity sequences for a PDB entry.
 */

export interface PdbEntity {
  pdb_id: string;
  entity_id: string;
  chains: string[];
  description: string;
  organism: string;
  sequence: string;
}

export interface PdbClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  searchUrl?: string;
  fastaUrl?: string;
}

export function parsePdbFasta(text: string): PdbEntity[] {
  const entities: PdbEntity[] = [];
  let current: PdbEntity | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      const [id = "", chainPart = "", description = "", organism = ""] = line.slice(1).split("|");
      const [pdbId, entityId = ""] = id.split("_");
      const chains = chainPart.replace(/^Chains?\s+/, "").split(",").map((c) => c.trim()).filter(Boolean);
      current = { pdb_id: pdbId, entity_id: entityId, chains, description, organism, sequence: "" };
      entities.push(current);
    } else if (current) {
      current.sequence += line;
    }
  }
  return entities;
}

export class PdbClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly searchUrl: string;
  private readonly fastaUrl: string;

  constructor(options: PdbClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.searchUrl = options.searchUrl ?? "https://search.rcsb.org/rcsbsearch/v2/query";
    this.fastaUrl = options.fastaUrl ?? "https://www.rcsb.org/fasta/entry";
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(url, { ...init, signal: controller.signal });
      if (!resp.ok) throw new Error(`PDB request failed with HTTP ${resp.status}`);
      return resp;
    } finally {
      clearTimeout(timer);
    }
  }

  /** PDB entry IDs whose polymer entities reference the UniProt accession. */
  public async findStructures(uniprot: string, limit = 20): Promise<string[]> {
    if (this.forceOffline) return [];
    const query = {
      query: {
        type: "terminal",
        service: "text",
        parameters: {
          attribute: "rcsb_polymer_entity_container_identifiers.reference_sequence_identifiers.database_accession",
          operator: "exact_match",
          value: uniprot,
        },
      },
      return_type: "entry",
      request_options: { paginate: { start: 0, rows: limit } },
    };
    const resp = await this.request(this.searchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(query),
    });
    const data: any = await resp.json();
    return (data.result_set ?? []).map((r: any) => String(r.identifier));
  }

  public async getEntities(pdbId: string): Promise<PdbEntity[]> {
    if (this.forceOffline) throw new Error("PDB is unavailable in offline mode");
    if (!/^[0-9][A-Za-z0-9]{3}$/.test(pdbId)) throw new Error(`Not a PDB id: '${pdbId}'`);
    const resp = await this.request(`${this.fastaUrl}/${encodeURIComponent(pdbId)}`);
    return parsePdbFasta(await resp.text());
  }
}
