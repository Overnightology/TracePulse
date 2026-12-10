/**
 * Cell line identity from Cellosaurus: the accession, what the line is, whether it is known
 * to be misidentified or contaminated, and its DepMap model ID when DepMap profiles it.
 */

export interface CellLineInfo {
  accession: string;           // Cellosaurus ID, e.g. CVCL_Y019
  name: string;
  species: string | null;
  sex: string | null;
  disease: string | null;
  category: string | null;     // e.g. "Cancer cell line", "Transformed cell line"
  problematic: string | null;  // Cellosaurus "Problematic cell line" note
  depmap_id: string | null;    // e.g. ACH-002475
}

export interface CellosaurusClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  baseUrl?: string;
}

const ACCESSION = /^CVCL_[A-Z0-9]{4}$/i;

/** Normalises a Cellosaurus JSON record. */
export function parseCellosaurusEntry(entry: any): CellLineInfo {
  const names: { type: string; value: string }[] = entry["name-list"] ?? [];
  const comments: { category: string; value: string }[] = entry["comment-list"] ?? [];
  const xrefs: { database: string; accession: string }[] = entry["xref-list"] ?? [];
  const species: { label?: string }[] = entry["species-list"] ?? [];
  const diseases: { label?: string }[] = entry["disease-list"] ?? [];
  return {
    accession: entry["accession-list"]?.find((a: any) => a.type === "primary")?.value ?? entry["accession-list"]?.[0]?.value,
    name: names.find((n) => n.type === "identifier")?.value ?? names[0]?.value ?? "",
    species: species[0]?.label ?? null,
    sex: entry.sex ?? null,
    disease: diseases[0]?.label ?? null,
    category: entry.category ?? null,
    problematic: comments.find((c) => c.category === "Problematic cell line")?.value ?? null,
    depmap_id: xrefs.find((x) => x.database === "DepMap")?.accession ?? null,
  };
}

const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export class CellosaurusClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly cache = new Map<string, CellLineInfo | null>();

  constructor(options: CellosaurusClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = options.baseUrl ?? "https://api.cellosaurus.org";
  }

  private async getJson(url: string): Promise<any> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`Cellosaurus request failed with HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /** Accession and every name (identifier and synonyms) of each search hit. */
  private async search(query: string, rows: number): Promise<{ accession: string; names: string[] }[]> {
    const body = await this.getJson(`${this.baseUrl}/search/cell-line?q=${encodeURIComponent(query)}&fields=ac,id,sy&format=json&rows=${rows}`);
    const list: any[] = body?.Cellosaurus?.["cell-line-list"] ?? [];
    return list.map((e) => ({
      accession: parseCellosaurusEntry(e).accession,
      names: (e["name-list"] ?? []).map((n: { value: string }) => n.value),
    }));
  }

  /** Full record for a Cellosaurus accession. */
  public async getByAccession(accession: string): Promise<CellLineInfo | null> {
    const body = await this.getJson(`${this.baseUrl}/cell-line/${encodeURIComponent(accession.toUpperCase())}?format=json`);
    const entry = body?.Cellosaurus?.["cell-line-list"]?.[0];
    return entry ? parseCellosaurusEntry(entry) : null;
  }

  /**
   * Resolves a cell line name ("HAP1", "HEK 293", "K-562") or a CVCL accession. Prefers an exact
   * identifier match, then an exact synonym, among human lines; null when nothing matches.
   */
  public async lookup(query: string): Promise<CellLineInfo | null> {
    const q = query.trim();
    if (this.forceOffline || !q) return null;
    // A cell-line name is letters, digits and a few separators. Reject anything else so Lucene
    // operators (* ? : ^ ~ [] {} \ and boolean words) cannot be injected into the Solr query.
    if (q.length > 64 || !/^[A-Za-z0-9 ._/()+-]+$/.test(q)) return null;
    const key = compact(q);
    if (this.cache.has(key)) return this.cache.get(key)!;
    let result: CellLineInfo | null = null;
    if (ACCESSION.test(q)) {
      result = await this.getByAccession(q);
    } else {
      // Exact identifier first ("HAP1"), then an exact synonym ("K562" for K-562). An id: search
      // ranks the exact name on top, but a sy: search ranks the parent line after its derived
      // lines ("K562-Dox", "K562 SimpleCell"…), so synonyms need a wide window.
      const term = q.replace(/["()]/g, "");
      const tries = [...new Set([term, term.replace(/\s+/g, "")])].flatMap((t) => [
        { query: `id:${t}`, rows: 50 },
        { query: `sy:${t}`, rows: 1000 },
      ]);
      for (const { query, rows } of tries) {
        const hits = await this.search(query, rows);
        const match = hits.find((h) => compact(h.names[0] ?? "") === key) ?? hits.find((h) => h.names.some((n) => compact(n) === key));
        if (match) {
          result = await this.getByAccession(match.accession);
          break;
        }
      }
    }
    this.cache.set(key, result);
    return result;
  }
}
