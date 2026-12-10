/**
 * UniProt Domain & Functional Feature Retrieval Tool
 *
 * UniProt client:
 * - Retrieves protein domains, topological regions, transmembrane helices,
 *   signal peptides, and functional motifs from the UniProt REST API.
 * - Resilient HTTP client with timeouts, retry logic, and deterministic offline fixture fallback.
 * - Maps residue coordinates and premature termination codons (PTC) to affected
 *   functional domains (e.g. loss of a catalytic residue, a disulfide bond or a signal peptide).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DomainDisruptionAssessment,
  UniProtDomainAnnotation,
  UniProtFeature,
} from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface UniProtClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  forceOffline?: boolean;
}

/**
 * The bundled UniProt entry, used when UniProt cannot be reached:
 * human neutrophil elastase (P08246), the protein of the example panel's locus.
 */
function loadBundledUniProtEntry(): any {
  const possiblePaths = [
    path.resolve(__dirname, "./fixtures/elane_uniprot_p08246.json"),
    path.resolve(__dirname, "../src/fixtures/elane_uniprot_p08246.json"),
    path.resolve(process.cwd(), "packages/annotation/src/fixtures/elane_uniprot_p08246.json"),
    path.resolve(process.cwd(), "src/fixtures/elane_uniprot_p08246.json"),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, "utf-8");
      return JSON.parse(raw);
    }
  }

  throw new Error(`Unable to locate elane_uniprot_p08246.json fixture. Searched in: ${possiblePaths.join(", ")}`);
}

export class UniProtClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly forceOffline: boolean;
  private readonly cache: Map<string, UniProtDomainAnnotation> = new Map();

  constructor(options: UniProtClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? "https://rest.uniprot.org";
    this.timeoutMs = options.timeoutMs ?? Number(process.env.TRACEPULSE_UNIPROT_TIMEOUT_MS ?? 15000);
    this.maxRetries = options.maxRetries ?? 1;
    this.forceOffline = options.forceOffline ?? false;

    // The bundled entry answers for every name ELANE's protein goes by
    const parsed = this.parseUniProtJson(loadBundledUniProtEntry());
    for (const key of ["P08246", "p08246", "ELANE", "elane", "ELNE_HUMAN"]) {
      this.cache.set(key, parsed);
    }
  }

  /**
   * Register a custom parsed UniProt annotation fixture.
   */
  public registerAnnotation(accession: string, annotation: UniProtDomainAnnotation): void {
    this.cache.set(accession, annotation);
  }

  /**
   * Retrieves protein domain annotations and topological features for a UniProt accession.
   * Falls back to deterministic local fixtures when offline or on network failure.
   */
  public async getProteinDomains(accession: string): Promise<UniProtDomainAnnotation> {
    const key = accession.trim();

    if (this.forceOffline && this.cache.has(key)) {
      return this.cache.get(key)!;
    }

    try {
      if (!this.forceOffline) {
        return await this.fetchFromUniProt(key);
      }
    } catch {
      if (this.cache.has(key)) {
        return this.cache.get(key)!;
      }
    }

    if (this.cache.has(key)) {
      return this.cache.get(key)!;
    }

    throw new Error(
      `UniProt entry for '${accession}' could not be retrieved from UniProt API or local cache.`
    );
  }

  /**
   * Live UniProt REST API query.
   */
  private async fetchFromUniProt(accession: string): Promise<UniProtDomainAnnotation> {
    let lastError: any = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.doFetchFromUniProt(accession);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error(`UniProt fetch failed for ${accession}`);
  }

  private async doFetchFromUniProt(accession: string): Promise<UniProtDomainAnnotation> {
    // A UniProt accession is 6 or 10 alphanumerics, optionally with an isoform suffix. Reject
    // anything else so a user-supplied value cannot inject a path or query into the live REST call.
    if (!/^[A-Z0-9]{6}([A-Z0-9]{4})?(-\d+)?$/i.test(accession)) {
      throw new Error(`Not a UniProt accession: '${accession}'`);
    }
    const url = `${this.baseUrl}/uniprotkb/${encodeURIComponent(accession)}.json`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    let resp: Response;
    try {
      resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          "Accept": "application/json",
          "User-Agent": "TracePulse/2 (Sanger CRISPR analysis)",
        },
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!resp.ok) {
      throw new Error(`UniProt API request failed with status ${resp.status}`);
    }

    const data: any = await resp.json();
    return this.parseUniProtJson(data);
  }

  /**
   * Parses raw UniProtKB JSON schema into clean UniProtDomainAnnotation model.
   */
  public parseUniProtJson(raw: any): UniProtDomainAnnotation {
    const accession: string = raw.primaryAccession ?? raw.id ?? "UNKNOWN";
    const entryName: string = raw.uniProtkbId ?? accession;
    const geneSymbol: string =
      raw.genes?.[0]?.geneName?.value ??
      raw.genes?.[0]?.synonyms?.[0]?.value ??
      entryName.split("_")[0];
    const proteinName: string =
      raw.proteinDescription?.recommendedName?.fullName?.value ??
      raw.proteinDescription?.alternativeNames?.[0]?.fullName?.value ??
      geneSymbol;

    const sequence: string = raw.sequence?.value ?? "";
    const length: number = raw.sequence?.length ?? sequence.length;

    const rawFeatures: any[] = raw.features ?? [];
    const features: UniProtFeature[] = [];

    for (const f of rawFeatures) {
      const type: string = f.type ?? "";
      const description: string = f.description ?? "";
      const start = f.location?.start?.value;
      const end = f.location?.end?.value;

      if (typeof start === "number" && typeof end === "number") {
        features.push({
          type,
          description,
          start,
          end,
          featureId: f.featureId,
        });
      }
    }

    const domains = features.filter((f) => f.type === "Domain");
    const topological_domains = features.filter((f) => f.type === "Topological domain");
    const motifs = features.filter((f) => f.type === "Motif");
    const binding_sites = features.filter((f) => f.type === "Binding site");
    const transmembrane_regions = features.filter((f) => f.type === "Transmembrane");
    const signal_peptide = features.find((f) => f.type === "Signal");

    return {
      accession,
      entryName,
      geneSymbol,
      proteinName,
      sequence,
      length,
      features,
      domains,
      topological_domains,
      motifs,
      binding_sites,
      signal_peptide,
      transmembrane_regions,
    };
  }

  /**
   * Identifies all protein features and domains that overlap a given amino acid residue index.
   */
  public mapResidueToFeatures(
    annotation: UniProtDomainAnnotation,
    residueIndex: number
  ): UniProtFeature[] {
    return annotation.features.filter(
      (f) => residueIndex >= f.start && residueIndex <= f.end
    );
  }

  /**
   * Assesses loss and disruption of functional domains caused by an indel edit
   * (based on cleavage site residue index and premature termination codon residue index).
   */
  public assessDomainDisruption(
    annotation: UniProtDomainAnnotation,
    cutResidueIndex: number,
    ptcResidueIndex: number | null
  ): DomainDisruptionAssessment {
    // If no PTC was generated (in-frame edit or unedited), evaluate localized alteration
    if (ptcResidueIndex === null) {
      const disrupted = annotation.features.filter(
        (f) => cutResidueIndex >= f.start && cutResidueIndex <= f.end
      );
      const retained = annotation.features.filter(
        (f) => cutResidueIndex < f.start || cutResidueIndex > f.end
      );

      return {
        cut_residue_index: cutResidueIndex,
        ptc_residue_index: null,
        retained_domains: retained.filter((f) => f.type === "Domain"),
        disrupted_domains: disrupted.filter((f) => f.type === "Domain"),
        lost_motifs: [],
        lost_binding_sites: disrupted.filter((f) => f.type === "Binding site"),
        transmembrane_status: "RETAINED",
        cytoplasmic_tail_status: "RETAINED",
        summary: `In-frame modification at residue ${cutResidueIndex}. Full protein length maintained without premature truncation.`,
      };
    }

    // Frameshift resulting in premature termination at ptcResidueIndex
    const terminationResidue = ptcResidueIndex;

    const retainedDomains: UniProtFeature[] = [];
    const disruptedDomains: UniProtFeature[] = [];
    const lostMotifs: UniProtFeature[] = [];
    const lostBindingSites: UniProtFeature[] = [];

    // Evaluate domains
    for (const d of annotation.domains) {
      if (d.end < cutResidueIndex && d.end < terminationResidue) {
        retainedDomains.push(d);
      } else {
        disruptedDomains.push(d);
      }
    }

    // Evaluate motifs
    for (const m of annotation.motifs) {
      if (m.start >= cutResidueIndex || m.start >= terminationResidue) {
        lostMotifs.push(m);
      }
    }

    // Evaluate binding sites
    for (const b of annotation.binding_sites) {
      if (b.start >= cutResidueIndex || b.start >= terminationResidue) {
        lostBindingSites.push(b);
      }
    }

    // Evaluate transmembrane helix
    let tmStatus: "RETAINED" | "DISRUPTED" | "COMPLETELY_LOST" = "RETAINED";
    if (annotation.transmembrane_regions.length > 0) {
      const tm = annotation.transmembrane_regions[0];
      if (terminationResidue < tm.start) {
        tmStatus = "COMPLETELY_LOST";
      } else if (terminationResidue <= tm.end) {
        tmStatus = "DISRUPTED";
      } else {
        tmStatus = "RETAINED";
      }
    }

    // Evaluate cytoplasmic tail
    let cytoStatus: "RETAINED" | "DISRUPTED" | "COMPLETELY_LOST" = "RETAINED";
    const cytoDomain = annotation.topological_domains.find(
      (t) => t.description.toLowerCase().includes("cytoplasmic")
    );
    if (cytoDomain) {
      if (terminationResidue < cytoDomain.start) {
        cytoStatus = "COMPLETELY_LOST";
      } else if (terminationResidue < cytoDomain.end) {
        cytoStatus = "DISRUPTED";
      } else {
        cytoStatus = "RETAINED";
      }
    }

    const lostDomainNames = disruptedDomains.map((d) => d.description || d.type).join(", ");
    const lostMotifNames = lostMotifs.map((m) => m.description || m.type).join(", ");

    const summaryParts: string[] = [
      `Premature termination at residue ${terminationResidue} (upstream cut at ${cutResidueIndex}).`,
    ];
    if (disruptedDomains.length > 0) {
      summaryParts.push(`Disrupts/deletes domains: [${lostDomainNames}].`);
    }
    if (tmStatus === "COMPLETELY_LOST") {
      summaryParts.push(`Transmembrane domain completely lost (receptor cannot anchor to cell surface).`);
    }
    if (lostMotifs.length > 0) {
      summaryParts.push(`Abolishes regulatory signaling motifs: [${lostMotifNames}].`);
    }

    return {
      cut_residue_index: cutResidueIndex,
      ptc_residue_index: ptcResidueIndex,
      retained_domains: retainedDomains,
      disrupted_domains: disruptedDomains,
      lost_motifs: lostMotifs,
      lost_binding_sites: lostBindingSites,
      transmembrane_status: tmStatus,
      cytoplasmic_tail_status: cytoStatus,
      summary: summaryParts.join(" "),
    };
  }
}
