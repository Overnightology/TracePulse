/**
 * Where a cut lies relative to a transcript, and the regulatory elements around it.
 *
 * A cut outside every exon is not necessarily intronic: a promoter guide cuts upstream of
 * the transcription start site, where there is no intron. The region is named from the
 * position alone, and Ensembl's Regulatory Build is asked separately what it has annotated
 * there. The two are kept apart because the Build is made from the cell types Ensembl
 * profiles, and a promoter used only in a lineage it does not sample, ELANE's in myeloid
 * progenitors for one, carries no annotation at all.
 */

import { genomicToCdna } from "./genome_map.js";
import { DEFAULT_SPECIES, getSpecies } from "./species.js";
import type { TranscriptStructure } from "./types.js";

/** How far upstream of the transcription start site a cut still counts as in the promoter. */
export const PROMOTER_WINDOW_BP = 1000;

export type CutRegionKind = "EXONIC" | "INTRONIC" | "PROMOTER" | "UPSTREAM" | "DOWNSTREAM";

export interface RegulatoryFeature {
  id: string;    // Ensembl stable ID, e.g. ENSR19_9C56
  type: string;  // as Ensembl names it: promoter, enhancer, CTCF_binding_site, open_chromatin_region, ...
  start: number; // chromosome coordinates, 1-based
  end: number;
}

/**
 * The region a position on the transcript's genomic span falls in.
 *
 * `offset` counts along the transcript from its first base, so it is negative upstream of the
 * transcription start site whichever strand the gene is on. `distance` is how many bases
 * separate a cut outside the transcript from its nearest end, and null inside it.
 */
export function regionAtOffset(t: TranscriptStructure, offset: number): { kind: CutRegionKind; distance: number | null } {
  if (offset < 0) return { kind: -offset <= PROMOTER_WINDOW_BP ? "PROMOTER" : "UPSTREAM", distance: -offset };
  const length = t.genomic_sequence?.length ?? 0;
  if (length > 0 && offset >= length) return { kind: "DOWNSTREAM", distance: offset - length + 1 };
  return { kind: genomicToCdna(t, offset) === null ? "INTRONIC" : "EXONIC", distance: null };
}

export function parseRegulatoryFeatures(body: unknown): RegulatoryFeature[] {
  if (!Array.isArray(body)) return [];
  return body
    .filter((f: any) => typeof f?.id === "string" && f.feature_type === "regulatory")
    .map((f: any) => ({ id: f.id, type: String(f.description ?? "regulatory"), start: Number(f.start), end: Number(f.end) }));
}

export interface RegulationClientOptions {
  forceOffline?: boolean;
  timeoutMs?: number;
  ensemblUrl?: string;
}

export class RegulationClient {
  private readonly forceOffline: boolean;
  private readonly timeoutMs: number;
  private readonly ensemblUrl: string;
  private readonly cache = new Map<string, RegulatoryFeature[]>();

  constructor(options: RegulationClientOptions = {}) {
    this.forceOffline = options.forceOffline ?? false;
    this.timeoutMs = options.timeoutMs ?? Number(process.env.TRACEPULSE_REGULATION_TIMEOUT_MS ?? 20000);
    this.ensemblUrl = options.ensemblUrl ?? "https://rest.ensembl.org";
  }

  /**
   * Regulatory Build features overlapping a chromosome position. Null when the species has no
   * Regulatory Build or TracePulse is offline, so that "nothing annotated" is never reported
   * for a lookup that was not made.
   */
  public async featuresAt(chromosome: string, position: number, species: string = DEFAULT_SPECIES): Promise<RegulatoryFeature[] | null> {
    if (this.forceOffline || !getSpecies(species).regulation) return null;
    const url = `${this.ensemblUrl}/overlap/region/${species}/${encodeURIComponent(chromosome)}:${position}-${position}?feature=regulatory`;
    const cached = this.cache.get(url);
    if (cached) return cached;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json", "User-Agent": "TracePulse/2 (Sanger CRISPR analysis)" } });
      if (!resp.ok) throw new Error(`Regulatory lookup failed with HTTP ${resp.status}`);
      const features = parseRegulatoryFeatures(await resp.json());
      this.cache.set(url, features);
      return features;
    } finally {
      clearTimeout(timer);
    }
  }
}
