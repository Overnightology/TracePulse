/**
 * Gene name suggestions while the target is typed, from MyGene.info. Ensembl has no prefix
 * search, and the usual slip is the human name in another species (ELANE for zebrafish ela2),
 * so the form lists the species' own official symbols, the ones Ensembl looks genes up by.
 */

import { getSpecies } from "./species.js";

export interface GeneSuggestion {
  symbol: string;
  name: string;
  ensembl_gene: string | null;
}

export interface GeneSuggestClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  baseUrl?: string;
}

/** What MyGene's query syntax is given: a gene symbol, never operators or wildcards of the user's own. */
const QUERY = /^[A-Za-z0-9][A-Za-z0-9._-]{1,29}$/;

/** Exact symbol first, then protein-coding genes, then the shortest name, so TP53 leads TP53TG1. */
export function rankSuggestions(query: string, hits: any[], limit: number): GeneSuggestion[] {
  const q = query.toLowerCase();
  const seen = new Set<string>();
  return hits
    .filter((h) => typeof h.symbol === "string" && h.ensembl)
    .map((h) => ({
      symbol: h.symbol as string,
      name: String(h.name ?? ""),
      ensembl_gene: (Array.isArray(h.ensembl) ? h.ensembl[0]?.gene : h.ensembl.gene) ?? null,
      coding: h.type_of_gene === "protein-coding",
    }))
    .sort(
      (a, b) =>
        Number(b.symbol.toLowerCase() === q) - Number(a.symbol.toLowerCase() === q) ||
        Number(b.symbol.toLowerCase().startsWith(q)) - Number(a.symbol.toLowerCase().startsWith(q)) ||
        Number(b.coding) - Number(a.coding) ||
        a.symbol.length - b.symbol.length ||
        a.symbol.localeCompare(b.symbol)
    )
    .filter((s) => !seen.has(s.symbol) && seen.add(s.symbol))
    .slice(0, limit)
    .map(({ coding: _coding, ...s }) => s);
}

export class GeneSuggestClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly cache = new Map<string, GeneSuggestion[]>();

  constructor(options: GeneSuggestClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.baseUrl = options.baseUrl ?? "https://mygene.info/v3";
  }

  /** Genes of the species whose symbol starts with, or one of whose aliases is, the query. */
  public async suggest(query: string, species: string, limit = 8): Promise<GeneSuggestion[]> {
    const q = query.trim();
    if (this.forceOffline || !QUERY.test(q)) return [];
    const taxon = getSpecies(species).taxon;
    const key = `${taxon}:${q.toLowerCase()}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const params = new URLSearchParams({
      q: `symbol:${q}^10 OR symbol:${q}* OR alias:${q}`,
      species: String(taxon),
      fields: "symbol,name,type_of_gene,ensembl.gene",
      size: "40",
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/query?${params}`, { signal: controller.signal, headers: { Accept: "application/json" } });
      if (!resp.ok) throw new Error(`MyGene request failed with HTTP ${resp.status}`);
      const body: any = await resp.json();
      const result = rankSuggestions(q, body?.hits ?? [], limit);
      this.cache.set(key, result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
}
