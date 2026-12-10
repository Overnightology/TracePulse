/**
 * Local DepMap data (Public 24Q4, CC BY 4.0), written by scripts/depmap-sync.ts into
 * <dataDir>/depmap. DepMap has no open API, so the release is downloaded once and read here:
 * absolute copy number along the genome per cell line, CRISPR gene effect (Chronos) per gene
 * and line, and the genes essential in nearly every line.
 */

import { existsSync, promises as fs } from "node:fs";
import path from "node:path";

export const DEPMAP_RELEASE = "DepMap Public 24Q4";

/** figshare file IDs of the DepMap Public 24Q4 release (article 27993248). */
export const DEPMAP_FILES = {
  models: 51065297,          // Model.csv
  profiles: 51065339,        // OmicsDefaultModelProfiles.csv
  allProfiles: 51065723,     // OmicsProfiles.csv
  copyNumber: 51065321,      // OmicsAbsoluteCNSegmentsProfile.csv
  commonEssentials: 51064916, // CRISPRInferredCommonEssentials.csv
  geneEffect: 51064667,      // CRISPRGeneEffect.csv
} as const;

export interface DepMapModel {
  model_id: string;  // ACH-…
  name: string;
  rrid: string | null; // Cellosaurus accession
}

/** [chromosome, start, end, absolute copies, minor-allele copies or null, loss of heterozygosity] */
export type CnSegment = [string, number, number, number, number | null, boolean];

export interface LocusCopyNumber {
  copies: number;
  minor_allele_copies: number | null;
  loh: boolean;
  /** Share of the line's genome without heterozygosity; near 1 when the absolute fit failed. */
  genome_loh_fraction: number;
}

export interface CnProfileSummary {
  genome_loh_fraction: number;
  modal_copies: number;
}

/** Gene effect is stored as int16 thousandths; this marks a missing value. */
export const EFFECT_MISSING = -32768;

export class DepMapData {
  private loaded: Promise<void> | null = null;
  private models: DepMapModel[] = [];
  private byRrid = new Map<string, DepMapModel>();
  private cn: Record<string, CnSegment[]> = {};
  private cnSummary: Record<string, CnProfileSummary> = {};
  private essentials = new Set<string>();
  private effectGenes = new Map<string, number>();
  private effectModels = new Map<string, number>();
  private effect: Int16Array | null = null;

  constructor(private readonly dir: string) {}

  /** True once depmap-sync has written the release. */
  get available(): boolean {
    return existsSync(path.join(this.dir, "manifest.json"));
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const read = async (name: string) => JSON.parse(await fs.readFile(path.join(this.dir, name), "utf-8"));
      this.models = await read("models.json");
      for (const m of this.models) if (m.rrid) this.byRrid.set(m.rrid.toUpperCase(), m);
      this.cn = await read("copy_number.json");
      this.cnSummary = await read("copy_number_summary.json");
      this.essentials = new Set(await read("common_essentials.json"));
      (await read("effect_genes.json") as string[]).forEach((g, i) => this.effectGenes.set(g, i));
      (await read("effect_models.json") as string[]).forEach((m, i) => this.effectModels.set(m, i));
      const buf = await fs.readFile(path.join(this.dir, "gene_effect.bin"));
      this.effect = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
    })();
    return this.loaded;
  }

  async modelForCellosaurus(accession: string): Promise<DepMapModel | null> {
    if (!this.available) return null;
    await this.load();
    return this.byRrid.get(accession.toUpperCase()) ?? null;
  }

  /** Absolute copy number of the segment covering a GRCh38 position, or null if uncovered. */
  async copyNumberAt(modelId: string, chromosome: string, position: number): Promise<LocusCopyNumber | null> {
    if (!this.available) return null;
    await this.load();
    const chrom = chromosome.replace(/^chr/i, "");
    const seg = this.cn[modelId]?.find(([c, s, e]) => c === chrom && position >= s && position <= e);
    return seg
      ? { copies: seg[3], minor_allele_copies: seg[4], loh: seg[5], genome_loh_fraction: this.cnSummary[modelId]?.genome_loh_fraction ?? 0 }
      : null;
  }

  /** Genome-wide copy-number summary of a line: its most common copy number and LOH share. */
  async profileSummary(modelId: string): Promise<CnProfileSummary | null> {
    if (!this.available) return null;
    await this.load();
    return this.cnSummary[modelId] ?? null;
  }

  /** Chronos gene effect: 0 is no effect, -1 the median of common essential genes. */
  async geneEffect(symbol: string, modelId: string): Promise<number | null> {
    if (!this.available) return null;
    await this.load();
    const g = this.effectGenes.get(symbol.toUpperCase());
    const m = this.effectModels.get(modelId);
    if (g === undefined || m === undefined || !this.effect) return null;
    const v = this.effect[g * this.effectModels.size + m];
    return v === EFFECT_MISSING ? null : v / 1000;
  }

  async isCommonEssential(symbol: string): Promise<boolean | null> {
    if (!this.available) return null;
    await this.load();
    return this.essentials.has(symbol.toUpperCase());
  }
}

/** Genome-wide LOH share and the most common copy number, weighted by segment length. */
export function summariseProfile(segments: CnSegment[]): CnProfileSummary {
  let total = 0;
  let loh = 0;
  const byCopies = new Map<number, number>();
  for (const [, start, end, copies, , isLoh] of segments) {
    const len = Math.max(0, end - start);
    total += len;
    if (isLoh) loh += len;
    byCopies.set(Math.round(copies), (byCopies.get(Math.round(copies)) ?? 0) + len);
  }
  const modal = [...byCopies.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2;
  return { genome_loh_fraction: total ? Math.round((loh / total) * 1000) / 1000 : 0, modal_copies: modal };
}
