/**
 * Known clinical variants at edited positions: dbSNP records (with ClinVar significance)
 * from the Ensembl Variation overlap endpoint, and ClinVar record summaries from NCBI E-utilities.
 */

import { DEFAULT_SPECIES } from "./species.js";

export interface KnownVariant {
  id: string;                      // rsID
  source: string;                  // "dbSNP" for human; e.g. "Mouse Genomes Project" or "EVA" elsewhere
  start: number;                   // on the species' current assembly, 1-based
  end: number;
  alleles: string[];               // e.g. ["C", "T"], forward strand
  clinical_significance: string[]; // ClinVar significance as reported by Ensembl, e.g. ["pathogenic"]; human only
}

export interface ClinVarRecord {
  id: string;                // ClinVar variation ID
  title: string;
  significance: string;      // germline classification, e.g. "Pathogenic"
  review_status: string;
  genes: string[];
}

export interface VariantClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  ensemblUrl?: string;
  eutilsUrl?: string;
}

export function parseOverlapVariants(body: unknown): KnownVariant[] {
  if (!Array.isArray(body)) return [];
  return body
    .filter((v: any) => typeof v?.id === "string")
    .map((v: any) => ({
      id: v.id,
      source: v.source ?? "dbSNP",
      start: Number(v.start),
      end: Number(v.end),
      alleles: Array.isArray(v.alleles) ? v.alleles.map(String) : [],
      clinical_significance: Array.isArray(v.clinical_significance) ? v.clinical_significance.map(String) : [],
    }));
}

export function parseClinVarSummary(body: any, id: string): ClinVarRecord | null {
  const doc = body?.result?.[id];
  if (!doc || doc.error) return null;
  const classification = doc.germline_classification ?? doc.clinical_significance ?? {};
  return {
    id,
    title: String(doc.title ?? ""),
    significance: String(classification.description ?? ""),
    review_status: String(classification.review_status ?? ""),
    genes: Array.isArray(doc.genes) ? doc.genes.map((g: any) => String(g.symbol)).filter(Boolean) : [],
  };
}

export class VariantClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly ensemblUrl: string;
  private readonly eutilsUrl: string;
  private readonly cache = new Map<string, unknown>();

  constructor(options: VariantClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? Number(process.env.TRACEPULSE_VARIANTS_TIMEOUT_MS ?? 20000);
    this.ensemblUrl = options.ensemblUrl ?? "https://rest.ensembl.org";
    this.eutilsUrl = options.eutilsUrl ?? "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
  }

  private async getJson(url: string): Promise<unknown> {
    if (this.cache.has(url)) return this.cache.get(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json", "User-Agent": "TracePulse/2 (Sanger CRISPR analysis)" } });
      if (resp.status === 400 || resp.status === 404) return null;
      if (!resp.ok) throw new Error(`Variant lookup failed with HTTP ${resp.status}`);
      const body = await resp.json();
      this.cache.set(url, body);
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Known variants overlapping chromosome positions [start, end] on the species' assembly: dbSNP
   * with ClinVar significance for human, Ensembl Variation's own sources for other species.
   */
  public async variantsAt(chromosome: string, start: number, end: number = start, species: string = DEFAULT_SPECIES): Promise<KnownVariant[]> {
    if (this.forceOffline) return [];
    const region = `${encodeURIComponent(chromosome)}:${start}-${end}`;
    return parseOverlapVariants(await this.getJson(`${this.ensemblUrl}/overlap/region/${species}/${region}?feature=variation`));
  }

  /** One variant record by rsID, as served by Ensembl Variation. */
  public async getDbSnpAnnotation(rsId: string, species: string = DEFAULT_SPECIES): Promise<KnownVariant | null> {
    if (this.forceOffline || !/^rs\d+$/i.test(rsId)) return null;
    const body: any = await this.getJson(`${this.ensemblUrl}/variation/${species}/${rsId}`);
    const mapping = body?.mappings?.[0];
    if (!body || !mapping) return null;
    return {
      id: body.name ?? rsId,
      source: "dbSNP",
      start: Number(mapping.start),
      end: Number(mapping.end),
      alleles: String(mapping.allele_string ?? "").split("/").filter(Boolean),
      clinical_significance: Array.isArray(body.clinical_significance) ? body.clinical_significance.map(String) : [],
    };
  }

  /** ClinVar record summary by variation ID (e.g. "12345" or "VCV000012345"). */
  public async getClinVarAnnotation(variationId: string): Promise<ClinVarRecord | null> {
    const id = variationId.replace(/^VCV0*/i, "").replace(/\.\d+$/, "");
    if (this.forceOffline || !/^\d+$/.test(id)) return null;
    return parseClinVarSummary(await this.getJson(`${this.eutilsUrl}/esummary.fcgi?db=clinvar&retmode=json&id=${id}`), id);
  }
}
