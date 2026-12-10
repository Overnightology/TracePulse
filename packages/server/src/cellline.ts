/**
 * The cell line behind an analysis: Cellosaurus identity plus DepMap copy number at the cut and
 * essentiality of the target, judged by the rule engine's CellLineGate.
 */

import { CellLineGate } from "@tracepulse/rules";
import {
  DEFAULT_SPECIES,
  getSpecies,
  mapReadToTranscript,
  readIndexToChromosome,
  STABLE_GENE_ID,
  STABLE_TRANSCRIPT_ID,
  type CellosaurusClient,
  type TranscriptStructure,
} from "@tracepulse/annotation";
import type { CellLineRecord, GenomePloidy } from "./contract.js";
import type { DepMapData } from "./depmap.js";

export interface CellLineDeps {
  cellosaurus: CellosaurusClient;
  depmap: DepMapData;
  config: { offline: boolean };
}

export interface Locus {
  chromosome: string;
  position: number; // on the species' current assembly
}

/** The cut on the chromosome when the read maps to the gene; otherwise the middle of the gene. */
export function cutLocus(transcript: TranscriptStructure, referenceRead: string | null, cutIndex: number | null): Locus | null {
  if (referenceRead && cutIndex !== null) {
    const mapping = mapReadToTranscript(referenceRead, transcript);
    const position = mapping ? readIndexToChromosome(transcript, mapping, cutIndex) : null;
    if (position !== null) return { chromosome: transcript.chromosome, position };
  }
  if (transcript.genomic_start === undefined || transcript.genomic_end === undefined) return null;
  return { chromosome: transcript.chromosome, position: Math.round((transcript.genomic_start + transcript.genomic_end) / 2) };
}

/**
 * Gene symbol and chromosome midpoint from Ensembl's lightweight lookup, for a gene symbol or a
 * stable gene or transcript ID. Faster than a full transcript structure, and works when that is unavailable.
 */
export async function geneLocus(
  query: string,
  offline: boolean,
  species: string = DEFAULT_SPECIES
): Promise<{ symbol: string; locus: Locus } | null> {
  const q = query.trim();
  if (offline || !q) return null;
  const url = STABLE_GENE_ID.test(q) || STABLE_TRANSCRIPT_ID.test(q)
    ? `https://rest.ensembl.org/lookup/id/${encodeURIComponent(q.replace(/\.\d+$/, ""))}?content-type=application/json`
    : `https://rest.ensembl.org/lookup/symbol/${species}/${encodeURIComponent(q)}?content-type=application/json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const g = (await resp.json()) as { display_name?: string; seq_region_name?: string; start?: number; end?: number };
    if (!g.seq_region_name || !g.start || !g.end) return null;
    // A transcript ID's display name is e.g. "ELANE-201"; the gene symbol is before the dash
    const symbol = (g.display_name ?? q).replace(/-\d{3}$/, "");
    return { symbol, locus: { chromosome: g.seq_region_name, position: Math.round((g.start + g.end) / 2) } };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ploidy of lines that DepMap does not profile or fits poorly, from their karyotypes as
 * reported by ATCC and the lines' originators. Keyed by Cellosaurus accession.
 */
const KNOWN_PLOIDY: Record<string, Omit<GenomePloidy, "source">> = {
  CVCL_Y019: { label: "near-haploid", copies: 1 }, // HAP1
  CVCL_A426: { label: "near-haploid", copies: 1 }, // KBM-7
  CVCL_0045: { label: "hypotriploid", copies: 3 }, // HEK293
  CVCL_0063: { label: "hypotriploid", copies: 3 }, // HEK293T
  CVCL_0291: { label: "near-diploid", copies: 2 }, // HCT 116
  CVCL_4388: { label: "near-diploid", copies: 2 }, // hTERT-RPE1
};

const PLOIDY_WORD = ["", "haploid", "diploid", "triploid", "tetraploid", "pentaploid", "hexaploid"];

/**
 * The genome ploidy of a line: from its known karyotype when listed, otherwise the most
 * common copy number in DepMap's profile, unless that profile's absolute fit is unreliable.
 */
export async function genomePloidy(accession: string | null, modelId: string | null, depmap: DepMapData): Promise<GenomePloidy | null> {
  const known = accession ? KNOWN_PLOIDY[accession.toUpperCase()] : undefined;
  if (known) return { ...known, source: "literature" };
  const summary = modelId ? await depmap.profileSummary(modelId) : null;
  if (!summary || summary.modal_copies < 1 || CellLineGate.unreliable(summary)) return null;
  const word = PLOIDY_WORD[summary.modal_copies];
  return { label: word ? `near-${word}` : `${summary.modal_copies} genome copies`, copies: summary.modal_copies, source: "DepMap" };
}

export async function cellLineRecord(
  query: string,
  gene: string | null,
  locus: Locus | null,
  userCopies: number | null,
  deps: CellLineDeps,
  species: string = DEFAULT_SPECIES // the target's; DepMap's copy number and gene effects are human
): Promise<CellLineRecord> {
  let lookupFailed = false;
  const info = await deps.cellosaurus.lookup(query).catch(() => {
    lookupFailed = true;
    return null;
  });
  const human = getSpecies(species).depmap;
  const model = info ? await deps.depmap.modelForCellosaurus(info.accession) : null;
  // The line's own profile still names its ploidy; what is read at the target needs a human gene
  const targetModel = human ? model : null;
  const cn = targetModel && locus ? await deps.depmap.copyNumberAt(targetModel.model_id, locus.chromosome, locus.position) : null;
  const evidence = {
    query,
    name: info?.name ?? null,
    lookup_failed: lookupFailed,
    problematic: info?.problematic ?? null,
    depmap: !human
      ? ("not_applicable" as const)
      : !deps.depmap.available
        ? ("not_installed" as const)
        : model
          ? ("profiled" as const)
          : ("not_profiled" as const),
    gene,
    gene_effect: targetModel && gene ? await deps.depmap.geneEffect(gene, targetModel.model_id) : null,
    common_essential: human && gene ? await deps.depmap.isCommonEssential(gene) : null,
    locus_copies: userCopies ?? cn?.copies ?? null,
    loh: userCopies !== null ? null : cn?.loh ?? null,
    genome_loh_fraction: cn?.genome_loh_fraction ?? null,
    copies_source: userCopies !== null ? ("user" as const) : cn ? ("DepMap" as const) : null,
  };
  return {
    ...evidence,
    accession: info?.accession ?? null,
    depmap_id: model?.model_id ?? null,
    disease: info?.disease ?? null,
    locus,
    genotype_copies: CellLineGate.copiesForGenotype(evidence),
    ploidy: info ? await genomePloidy(info.accession, model?.model_id ?? null, deps.depmap) : null,
    issues: new CellLineGate().check(evidence),
  };
}
