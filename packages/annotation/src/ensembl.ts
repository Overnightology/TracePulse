/**
 * Ensembl & NCBI Exon Structure Retrieval Tool
 *
 * Ensembl REST client:
 * - Fetches transcript exon coordinates, CDS boundaries, and cDNA sequences via Ensembl REST API.
 * - Resilient HTTP client with timeouts, retry logic, and deterministic offline fixture fallback.
 * - Provides coordinate mapping from cDNA positions to exon boundaries and calculates distances
 *   to downstream exon-exon junctions (critical for the 50-55 nt NMD rule).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { GeneTranscripts, parseGeneTranscripts } from "./gene_transcripts.js";
import { DEFAULT_SPECIES, getSpecies, STABLE_GENE_ID, STABLE_TRANSCRIPT_ID } from "./species.js";
import { Exon, ExonMappingResult, TranscriptStructure } from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface EnsemblClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  forceOffline?: boolean;
  /**
   * Directory for transcripts fetched earlier. Ensembl can take the better part of a
   * minute to serve a transcript span, and the answer only changes with a release, so a
   * transcript is read from here when one is stored and written here after a live fetch.
   * A stored copy is also what makes the biology work when Ensembl is unreachable.
   */
  cacheDir?: string | null;
  /** Days before a stored transcript is refetched; a stale copy is still used if the fetch fails. */
  cacheMaxAgeDays?: number;
}

interface CachedTranscript {
  cached_at: string;
  transcript: TranscriptStructure;
}

/**
 * The bundled transcript, used when Ensembl cannot be reached: human ELANE
 * (ENST00000263621 / NM_001972.4), the locus of the simulated example panel.
 */
function loadBundledTranscript(): TranscriptStructure {
  const possiblePaths = [
    path.resolve(__dirname, "./fixtures/elane_transcript.json"),
    path.resolve(__dirname, "../src/fixtures/elane_transcript.json"),
    path.resolve(process.cwd(), "packages/annotation/src/fixtures/elane_transcript.json"),
    path.resolve(process.cwd(), "src/fixtures/elane_transcript.json"),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, "utf-8");
      return JSON.parse(raw) as TranscriptStructure;
    }
  }

  throw new Error(`Unable to locate elane_transcript.json fixture. Searched in: ${possiblePaths.join(", ")}`);
}

/** Ensembl answered, and the gene or transcript does not exist there. */
export class GeneNotFoundError extends Error {}

export class EnsemblClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly forceOffline: boolean;
  private readonly fixtureCache: Map<string, TranscriptStructure> = new Map();
  private readonly liveCache: Map<string, TranscriptStructure> = new Map();
  private readonly cacheDir: string | null;
  private readonly cacheMaxAgeMs: number;

  constructor(options: EnsemblClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? "https://rest.ensembl.org";
    // Ensembl answers a lookup in well under a second, but a sequence fetch for a
    // whole transcript span routinely takes ten seconds or more. A budget that cannot
    // cover it loses the genomic sequence, and with it the genome mapping, the codon
    // consequences and the known-variant lookup that depend on it.
    this.timeoutMs =
      options.timeoutMs ?? Number(process.env.TRACEPULSE_ENSEMBL_TIMEOUT_MS ?? 60000);
    this.maxRetries = options.maxRetries ?? 1;
    this.forceOffline = options.forceOffline ?? false;
    this.cacheDir = options.cacheDir ?? process.env.TRACEPULSE_ENSEMBL_CACHE_DIR ?? null;
    this.cacheMaxAgeMs = (options.cacheMaxAgeDays ?? 30) * 24 * 60 * 60 * 1000;

    // The bundled transcript answers for every name ELANE goes by
    const elane = loadBundledTranscript();
    for (const key of [
      "ELANE",
      "elane",
      "ENSG00000197561",
      "ENST00000263621",
      "ENST00000263621.4",
      "NM_001972",
      "NM_001972.4",
    ]) {
      this.fixtureCache.set(key, elane);
    }
  }

  /**
   * The cache key of a query. A stable ID names its own species, and human keeps the bare name
   * so transcripts stored before other species were supported are still found. Any other
   * species' gene names are prefixed, since mouse Elane and human ELANE differ only in case.
   */
  private cacheKey(identifier: string, species: string): string {
    const id = identifier.trim();
    if (species === DEFAULT_SPECIES || STABLE_TRANSCRIPT_ID.test(id) || STABLE_GENE_ID.test(id)) return id;
    return `${species}__${id}`;
  }

  private cacheFile(key: string): string | null {
    if (!this.cacheDir) return null;
    const safe = key.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_").slice(0, 100);
    return safe ? path.join(this.cacheDir, `${safe}.json`) : null;
  }

  /** A transcript stored by an earlier run, with whether it is old enough to refetch. */
  private readFromDisk(key: string): { transcript: TranscriptStructure; stale: boolean } | null {
    const file = this.cacheFile(key);
    if (!file) return null;
    try {
      const entry = JSON.parse(fs.readFileSync(file, "utf-8")) as CachedTranscript;
      if (!entry?.transcript?.transcript_id) return null;
      const age = Date.now() - Date.parse(entry.cached_at);
      return { transcript: entry.transcript, stale: !(age >= 0) || age > this.cacheMaxAgeMs };
    } catch {
      return null;
    }
  }

  private writeToDisk(key: string, transcript: TranscriptStructure): void {
    const file = this.cacheFile(key);
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const entry: CachedTranscript = { cached_at: new Date().toISOString(), transcript };
      fs.writeFileSync(file, JSON.stringify(entry));
    } catch {
      // A cache that cannot be written is not a reason to fail the analysis.
    }
  }

  /**
   * Every transcript of the gene, and the gene's genomic span with flanks.
   *
   * The span is padded because a guide can sit upstream of the first exon, in the
   * promoter, where a transcript's own sequence would not reach. Cached alongside the
   * transcripts, since Ensembl is slow and the answer changes only with a release.
   */
  public async getGeneTranscripts(
    identifier: string,
    species: string = DEFAULT_SPECIES,
    flank: number = 2000
  ): Promise<{ gene: GeneTranscripts; span: string; span_start: number }> {
    const key = `gene_${this.cacheKey(identifier, species)}_${flank}`;
    const stored = this.readGeneFromDisk(key);
    if (stored && (!stored.stale || this.forceOffline)) return stored.value;
    if (this.forceOffline) {
      if (stored) return stored.value;
      throw new Error(`Transcripts for '${identifier}' are not cached and Ensembl is offline`);
    }

    try {
      // A stable gene OR transcript id goes to lookup/id; only an actual symbol uses lookup/symbol.
      // (lookup/symbol rejects a transcript id with HTTP 400.) A Transcript response is resolved to
      // its parent gene just below.
      const isStableId = STABLE_GENE_ID.test(identifier) || STABLE_TRANSCRIPT_ID.test(identifier);
      const lookupUrl = isStableId
        ? `${this.baseUrl}/lookup/id/${encodeURIComponent(identifier)}?expand=1`
        : `${this.baseUrl}/lookup/symbol/${encodeURIComponent(species)}/${encodeURIComponent(identifier)}?expand=1`;
      let body = await this.getJson(lookupUrl);
      // lookup of a transcript id returns the Transcript, whose Parent is only the gene id string
      // (no sibling transcripts). Resolve to the parent gene and look it up expanded, so we get the
      // gene with all of its transcripts — which is what the coverage check needs.
      if (body?.object_type === "Transcript") {
        const parentId = typeof body.Parent === "string" ? body.Parent : body.Parent?.id;
        if (parentId) body = await this.getJson(`${this.baseUrl}/lookup/id/${encodeURIComponent(parentId)}?expand=1`);
      }
      const gene = parseGeneTranscripts(body);
      if (!gene.gene_id || gene.transcripts.length === 0) {
        throw new Error(`Ensembl returned no transcripts for '${identifier}'`);
      }
      const seq = await this.getJson(
        `${this.baseUrl}/sequence/id/${gene.gene_id}?type=genomic;expand_5prime=${flank};expand_3prime=${flank}`
      );
      const value = {
        gene,
        span: String(seq?.seq ?? "").toUpperCase(),
        span_start: Math.max(1, gene.start - flank),
      };
      if (!value.span) throw new Error(`Ensembl returned no sequence for '${gene.gene_id}'`);
      this.writeGeneToDisk(key, value);
      return value;
    } catch (err) {
      if (stored) return stored.value; // an old copy beats no answer
      throw err;
    }
  }

  private async getJson(url: string): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "TracePulse/2 (Sanger CRISPR analysis)",
        },
      });
      if (!resp.ok) throw new Error(`Ensembl request failed with HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private readGeneFromDisk(
    key: string
  ): { value: { gene: GeneTranscripts; span: string; span_start: number }; stale: boolean } | null {
    const file = this.cacheFile(key);
    if (!file) return null;
    try {
      const entry = JSON.parse(fs.readFileSync(file, "utf-8")) as {
        cached_at: string;
        value: { gene: GeneTranscripts; span: string; span_start: number };
      };
      if (!entry?.value?.gene?.gene_id) return null;
      const age = Date.now() - Date.parse(entry.cached_at);
      return { value: entry.value, stale: !(age >= 0) || age > this.cacheMaxAgeMs };
    } catch {
      return null;
    }
  }

  private writeGeneToDisk(key: string, value: { gene: GeneTranscripts; span: string; span_start: number }): void {
    const file = this.cacheFile(key);
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ cached_at: new Date().toISOString(), value }));
    } catch {
      // A cache that cannot be written is not a reason to fail the lookup.
    }
  }

  /**
   * Register a custom transcript fixture into the local cache.
   */
  public registerFixture(key: string, transcript: TranscriptStructure): void {
    this.fixtureCache.set(key, transcript);
  }

  /**
   * Retrieves transcript structure, exon coordinates, CDS boundaries, and cDNA sequence.
   * If offline or network fails, automatically falls back to deterministic fixtures.
   */
  public async getTranscriptStructure(identifier: string, species: string = DEFAULT_SPECIES): Promise<TranscriptStructure> {
    const normalizedKey = this.cacheKey(identifier, species);
    const cached = this.liveCache.get(normalizedKey);
    if (cached) return cached;
    // The bundled fixtures are human, so a gene name in another species never falls back to one
    const fixture = normalizedKey === identifier.trim() ? this.fixtureCache.get(normalizedKey) : undefined;

    // If forced offline or already in cache without network preference, check cache
    if (this.forceOffline && fixture) return fixture;

    const stored = this.readFromDisk(normalizedKey);
    if (stored && (!stored.stale || this.forceOffline)) {
      this.liveCache.set(normalizedKey, stored.transcript);
      return stored.transcript;
    }

    let failure: Error | null = null;
    try {
      // Attempt live REST API retrieval if not forced offline
      if (!this.forceOffline) {
        const fetched = await this.fetchFromEnsembl(identifier.trim(), species);
        this.liveCache.set(normalizedKey, fetched);
        this.writeToDisk(normalizedKey, fetched);
        this.writeToDisk(fetched.transcript_id, fetched);
        return fetched;
      }
    } catch (err) {
      failure = err as Error;
      // A copy from an earlier run beats failing, even an old one
      if (stored) return stored.transcript;
      if (fixture) return fixture;
      if (this.forceOffline) throw err;
    }

    // Check offline cache as final fallback
    if (fixture) return fixture;

    // The cause says whether the name is wrong or Ensembl is down, which the user acts on differently
    throw new Error(
      `Transcript structure for '${identifier}' could not be retrieved from Ensembl or offline cache.`,
      failure ? { cause: failure } : undefined
    );
  }

  /**
   * Live Ensembl REST API lookup with timeout and parsing into TranscriptStructure.
   */
  private async fetchFromEnsembl(identifier: string, species: string): Promise<TranscriptStructure> {
    let lastError: any = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.doFetchFromEnsembl(identifier, species);
      } catch (err) {
        lastError = err;
        if (err instanceof GeneNotFoundError) break; // asking again will not find it
      }
    }
    throw lastError ?? new Error(`Ensembl fetch failed for ${identifier}`);
  }

  private async _fetchSeq(id: string, type: string): Promise<string> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/sequence/id/${id}?type=${type}`, {
        signal: controller.signal,
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
      });
      if (resp.status === 400 || resp.status === 404) return "";
      if (!resp.ok) throw new Error(`Ensembl is not answering (HTTP ${resp.status} on a sequence request); try again in a few minutes`);
      const data = await resp.json();
      return (data as any).seq ?? "";
    } finally {
      clearTimeout(timeoutId);
    }
  }

  public async getUniprotAccession(t: TranscriptStructure): Promise<string | null> {
    if (t.uniprot_accession) return t.uniprot_accession ?? null;
    if (!t.translation_id) return null;
    // Reviewed entries first; many zebrafish proteins have only an unreviewed (TrEMBL) one
    for (const db of ["Uniprot/SWISSPROT", "Uniprot/SPTREMBL"]) {
      const accession = await this.uniprotXref(t.translation_id, db);
      if (accession) {
        t.uniprot_accession = accession;
        return accession;
      }
    }
    return null;
  }

  private async uniprotXref(translationId: string, db: string): Promise<string | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/xrefs/id/${translationId}?external_db=${db}`, {
        signal: controller.signal,
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      return Array.isArray(data) && data.length > 0 ? data[0].primary_id ?? null : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async doFetchFromEnsembl(identifier: string, species: string): Promise<TranscriptStructure> {
    const isEnst = STABLE_TRANSCRIPT_ID.test(identifier);
    const lookupUrl = isEnst
      ? `${this.baseUrl}/lookup/id/${encodeURIComponent(identifier)}?expand=1`
      : `${this.baseUrl}/lookup/symbol/${encodeURIComponent(species)}/${encodeURIComponent(identifier)}?expand=1`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    let lookupResp: Response;
    try {
      lookupResp = await fetch(lookupUrl, {
        signal: controller.signal,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
          "User-Agent": "TracePulse/2 (Sanger CRISPR analysis)",
        },
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (lookupResp.status === 400 || lookupResp.status === 404) {
      throw new GeneNotFoundError(
        isEnst ? `Ensembl has no transcript ${identifier}` : `Ensembl has no ${getSpecies(species).label.toLowerCase()} gene named '${identifier}'`
      );
    }
    if (!lookupResp.ok) {
      throw new Error(`Ensembl is not answering (HTTP ${lookupResp.status}); try again in a few minutes`);
    }

    const data: any = await lookupResp.json();
    let transcriptData = isEnst ? data : null;

    if (!isEnst && Array.isArray(data.Transcript)) {
      transcriptData =
        data.Transcript.find((t: any) => t.is_canonical === 1) ?? data.Transcript[0];
    }

    if (!transcriptData) {
      throw new Error(`No transcript found in Ensembl response for ${identifier}`);
    }

    const transcriptId = transcriptData.id;

    // Independent requests, so the wait is the slowest one rather than their sum.
    const [cdnaSeq, cdsSeq, genomicSeq, proteinSeq] = await Promise.all([
      this._fetchSeq(transcriptId, "cdna"),
      this._fetchSeq(transcriptId, "cds"),
      this._fetchSeq(transcriptId, "genomic"),
      this._fetchSeq(transcriptId, "protein"),
    ]);

    const rawExons: any[] = transcriptData.Exon ?? [];
    rawExons.sort((a, b) => (transcriptData.strand === 1 ? a.start - b.start : b.end - a.end));

    let accumulatedLength = 0;
    let genomicOffset = 0;
    const exons: Exon[] = rawExons.map((e, idx) => {
      const len = Math.abs(e.end - e.start) + 1;
      const startPos = accumulatedLength + 1;
      accumulatedLength += len;
      const gStart = genomicOffset;
      const gEnd = genomicOffset + len;
      if (idx < rawExons.length - 1) {
        const nextE = rawExons[idx+1];
        const intronLen = (transcriptData.strand === 1 ? nextE.start - e.end : e.start - nextE.end) - 1;
        genomicOffset += len + intronLen;
      }
      return {
        exon_number: idx + 1,
        exon_id: e.id,
        cdna_start: startPos,
        cdna_end: accumulatedLength,
        length: len,
        genomic_offset_start: gStart,
        genomic_offset_end: gEnd,
      };
    });

    const exonJunctions = exons.slice(0, -1).map((e) => e.cdna_end);
    const lastJunction = exonJunctions.length > 0 ? exonJunctions[exonJunctions.length - 1] : 0;

    let cdsStart: number | null = null;
    let cdsEnd: number | null = null;

    // Prefer coordinate-based CDS boundaries from the Ensembl Translation object
    // over fragile indexOf matching which can produce false positives.
    const translation = transcriptData.Translation;
    if (translation && translation.start != null && translation.end != null) {
      const strand = transcriptData.strand;
      // Map genomic CDS start/end to cDNA coordinates via exon boundaries
      const cdsStartGenomic = strand === 1 ? translation.start : translation.end;
      const cdsEndGenomic = strand === 1 ? translation.end : translation.start;
      let cdnaOffset = 0;
      for (const rawExon of rawExons) {
        const exonStart = Math.min(rawExon.start, rawExon.end);
        const exonEnd = Math.max(rawExon.start, rawExon.end);
        const exonLen = exonEnd - exonStart + 1;
        if (cdsStart === null && cdsStartGenomic >= exonStart && cdsStartGenomic <= exonEnd) {
          cdsStart = cdnaOffset + (strand === 1
            ? cdsStartGenomic - exonStart + 1
            : exonEnd - cdsStartGenomic + 1);
        }
        if (cdsEnd === null && cdsEndGenomic >= exonStart && cdsEndGenomic <= exonEnd) {
          cdsEnd = cdnaOffset + (strand === 1
            ? cdsEndGenomic - exonStart + 1
            : exonEnd - cdsEndGenomic + 1);
        }
        cdnaOffset += exonLen;
      }
      // Ensure cds_end includes the stop codon (3 nt past the last coding base)
      if (cdsStart !== null && cdsEnd !== null && cdsSeq) {
        cdsEnd = cdsStart + cdsSeq.length - 1;
      }
    }

    // Fallback: use sequence matching only when Translation coordinates are unavailable
    if ((cdsStart === null || cdsEnd === null) && cdsSeq && cdnaSeq.includes(cdsSeq)) {
      cdsStart = cdnaSeq.indexOf(cdsSeq) + 1;
      cdsEnd = cdsStart + cdsSeq.length - 1;
    }

    const result: TranscriptStructure = {
      transcript_id: transcriptId,
      gene_id: transcriptData.Parent ?? data.id,
      gene_symbol: data.display_name ?? identifier,
      species: String(transcriptData.species ?? data.species ?? species),
      chromosome: String(transcriptData.seq_region_name),
      strand: transcriptData.strand,
      cdna_length: cdnaSeq.length,
      cds_start: cdsStart,
      cds_end: cdsEnd,
      cds_length: cdsSeq ? cdsSeq.length : null,
      protein_length: proteinSeq ? proteinSeq.length : null,
      exons,
      exon_junctions_cdna: exonJunctions,
      last_exon_junction_cdna: lastJunction,
      cdna_sequence: cdnaSeq,
      genomic_sequence: genomicSeq,
      genomic_start: transcriptData.start,
      genomic_end: transcriptData.end,
      protein_sequence: proteinSeq,
      translation_id: transcriptData.Translation?.id,
    };

    // Cache live results by the resolved transcript ID; the caller caches the query it was asked
    this.liveCache.set(transcriptId, result);
    return result;
  }

  public mapCdnaToExon(transcript: TranscriptStructure, cdnaPos: number): ExonMappingResult {
    if (cdnaPos < 1 || cdnaPos > transcript.cdna_length) {
      throw new RangeError(
        `cDNA position ${cdnaPos} is outside valid transcript bounds [1, ${transcript.cdna_length}]`
      );
    }

    const totalExons = transcript.exons.length;
    for (const exon of transcript.exons) {
      if (cdnaPos >= exon.cdna_start && cdnaPos <= exon.cdna_end) {
        const offset = cdnaPos - exon.cdna_start + 1;
        const isLast = exon.exon_number === totalExons;
        const distDownstream = isLast ? null : exon.cdna_end - cdnaPos;
        const distToLastJunction = (transcript.last_exon_junction_cdna ?? 0) - cdnaPos;

        return {
          exon_number: exon.exon_number,
          exon_id: exon.exon_id,
          offset_in_exon: offset,
          is_first_exon: exon.exon_number === 1,
          is_last_exon: isLast,
          distance_to_downstream_junction: distDownstream,
          distance_to_last_junction: distToLastJunction,
        };
      }
    }

    throw new Error(`cDNA position ${cdnaPos} could not be resolved to an exon in ${transcript.transcript_id}`);
  }

  /**
   * Calculates the distance in nucleotides from a cDNA coordinate to the 3'-most (last)
   * exon-exon junction.
   *
   * Note:
   * Positive distance (> 0): upstream of the last junction.
   * Negative distance (< 0): inside the terminal (last) exon, downstream of all junctions.
   * Zero distance (= 0): exactly at the last junction.
   */
  public calculateDistanceToLastJunction(transcript: TranscriptStructure, cdnaPos: number): number {
    return (transcript.last_exon_junction_cdna ?? 0) - cdnaPos;
  }

  /**
   * Returns all downstream exon-exon junctions (cDNA coordinates) after the specified cDNA position.
   */
  public getDownstreamJunctions(transcript: TranscriptStructure, cdnaPos: number): number[] {
    return transcript.exon_junctions_cdna.filter((junc) => junc >= cdnaPos);
  }
}
