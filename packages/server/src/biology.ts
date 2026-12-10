import {
  PairedReadConcordanceGate,
  RescueProtocolCompiler,
  SangerQcEvaluator,
  transcriptCoverageNote,
  type Issue,
  type SangerQcDecision,
  type TraceMetricState,
} from "@tracepulse/rules";
import {
  baseEditCdnaEdits,
  baseEditConsequences,
  coverageAtCut,
  DEFAULT_SPECIES,
  EnsemblClient,
  getSpecies,
  findCutInSpan,
  findGuideCutInCdna,
  genomicOffsetToChromosome,
  genomicToCdna,
  hdrConsequences,
  mapReadToTranscript,
  readCutToGenomic,
  readIndexToChromosome,
  readIndexToGenomic,
  ReasoningEngine,
  regionAtOffset,
  RegulationClient,
  VariantClient,
  type CutCoverage,
  type EditConsequence,
  type AnnotationInput,
  type TranscriptStructure,
} from "@tracepulse/annotation";
import type { AnalysisCore, AnalysisSettings, AnalysisTarget, CoreSample, CutRegion, RecordSample, SampleBiology } from "./contract.js";

export interface BiologyDeps {
  ensembl: EnsemblClient;
  engine: ReasoningEngine;
  variants?: VariantClient;
  regulation?: RegulationClient;
}

/**
 * Which of the gene's transcripts the guide's cut reaches, with the rule engine's note on it.
 *
 * The guide is located in the gene's genomic span rather than in the read, so the answer
 * is available while the analysis is being set up, before any file has been sequenced.
 */
export async function transcriptCoverage(
  query: string,
  guide: string,
  deps: BiologyDeps,
  species: string = DEFAULT_SPECIES
): Promise<{ coverage: CutCoverage; note: Issue | null } | null> {
  const { gene, span, span_start } = await deps.ensembl.getGeneTranscripts(query, species);
  const cut = findCutInSpan(span, span_start, guide, gene.strand);
  if (!cut) return null;
  const coverage = coverageAtCut(gene, cut.cut_position);
  return { coverage, note: transcriptCoverageNote(coverage) };
}

/** The underlying failure (unknown name, Ensembl down) rather than the generic wrapper. */
const reason = (err: Error): string => (err.cause instanceof Error ? err.cause.message : err.message);

export async function resolveTarget(
  query: string | undefined,
  uniprotOverride: string | undefined,
  deps: BiologyDeps,
  species: string = DEFAULT_SPECIES
): Promise<{ target: AnalysisTarget | null; transcript: TranscriptStructure | null }> {
  if (!query) return { target: null, transcript: null };
  try {
    const transcript = await deps.ensembl.getTranscriptStructure(query, species);
    const accession = uniprotOverride || (await deps.ensembl.getUniprotAccession(transcript));
    return {
      target: {
        query,
        // An Ensembl ID names its own species, which can differ from the one chosen on the form
        species: transcript.species || species,
        transcript_id: transcript.transcript_id,
        gene_symbol: transcript.gene_symbol,
        uniprot_accession: accession ?? null,
        status: "RESOLVED",
        message: null,
      },
      transcript,
    };
  } catch (err) {
    return {
      target: {
        query,
        species,
        transcript_id: null,
        gene_symbol: null,
        uniprot_accession: uniprotOverride || null,
        status: "UNRESOLVED",
        message: `Could not load ${query} from Ensembl: ${reason(err as Error)}`,
      },
      transcript: null,
    };
  }
}

type LocatedCut = {
  cutCdna: number | null;
  location: SampleBiology["cut_location"];
  region: Omit<CutRegion, "regulatory_features"> | null;
  notes: string[];
};

export function locateCut(core: Omit<AnalysisCore, "samples">, transcript: TranscriptStructure): LocatedCut {
  const mapping = mapReadToTranscript(core.reference.base_calls, transcript);
  if (mapping) {
    const offset = readCutToGenomic(mapping, core.guide_hit.cut_index);
    const { kind, distance } = regionAtOffset(transcript, offset);
    const region = {
      kind,
      chromosome: transcript.chromosome,
      position: genomicOffsetToChromosome(transcript, offset),
      distance_to_transcript: distance,
    };
    return { cutCdna: genomicToCdna(transcript, offset), location: kind, region, notes: regionNotes(region, transcript) };
  }
  try {
    return {
      cutCdna: findGuideCutInCdna(transcript, core.guide_hit.guide),
      location: "EXONIC",
      region: null,
      notes: ["Cut placed by matching the guide to the cDNA (genomic sequence unavailable)"],
    };
  } catch {
    return { cutCdna: null, location: "UNMAPPED", region: null, notes: ["The read could not be placed on the transcript"] };
  }
}

function regionNotes(region: Omit<CutRegion, "regulatory_features">, transcript: TranscriptStructure): string[] {
  const d = region.distance_to_transcript;
  // A region outside the transcript is named from this transcript's ends; another
  // transcript of the gene can start further out and contain the cut.
  const others = `Placed against ${transcript.transcript_id}; another transcript of the gene may start or end elsewhere`;
  switch (region.kind) {
    case "INTRONIC":
      return ["Cut site is intronic"];
    case "PROMOTER":
      return [`Cut site is ${d} bp upstream of the transcription start site, in the promoter region`, others];
    case "UPSTREAM":
      return [`Cut site is ${d} bp upstream of the transcription start site, further out than the promoter region`, others];
    case "DOWNSTREAM":
      return [`Cut site is ${d} bp past the 3' end of the transcript`, others];
    default:
      return [];
  }
}

/** The cut's region with the regulatory elements Ensembl annotates at it, and a note when the lookup failed. */
async function annotateRegion(
  region: LocatedCut["region"],
  transcript: TranscriptStructure,
  regulation: RegulationClient | undefined
): Promise<{ region: CutRegion | null; note: string | null }> {
  if (!region) return { region: null, note: null };
  if (!regulation || region.position === null) return { region: { ...region, regulatory_features: null }, note: null };
  try {
    const features = await regulation.featuresAt(region.chromosome, region.position, transcript.species);
    return { region: { ...region, regulatory_features: features }, note: null };
  } catch {
    return { region: { ...region, regulatory_features: null }, note: "Regulatory annotation could not be looked up" };
  }
}

/**
 * The allele the editing reagent wrote, in the cDNA coordinates the translator needs.
 *
 * For a donor or a pegRNA that is the intended edit. For a base editor it is the positions
 * that converted, taken together: Sanger measures each position on its own and cannot say
 * which conversions share a molecule, so the protein is the one where every converted
 * position is converted, and the per-position fractions stay in the base conversion table.
 * The frequency reported is the target conversion, or the highest conversion when the
 * editing window itself did not convert.
 *
 * Returns undefined when there is nothing to report, or when the read cannot be placed on
 * the transcript, in which case the report falls back to the indel alleles alone.
 */
function templatedAllele(
  core: Omit<AnalysisCore, "samples">,
  sample: CoreSample,
  transcript: TranscriptStructure,
  mapping: ReturnType<typeof mapReadToTranscript>
): NonNullable<AnnotationInput["templated_allele"]> | undefined {
  if (!mapping) return undefined;

  if (core.mode === "BASE_EDITING") {
    const be = sample.base_editing;
    if (!be) return undefined;
    const edits = baseEditCdnaEdits(transcript, mapping, core.guide_hit, be);
    const converted = be.positions.filter((p) => p.is_source_base && p.converted_fraction >= 0.1);
    const efficiency = be.target_conversion > 0
      ? be.target_conversion
      : Math.max(0, ...converted.map((p) => p.converted_fraction));
    if (edits.length === 0 || efficiency <= 0) return undefined;
    // The indel fit cannot see a change that alters no length, so it counted these
    // molecules as unedited; the pipeline takes them back out of that allele.
    return { edits, efficiency, label: be.editor, shares_the_unedited_allele: true };
  }

  if (core.mode !== "HDR" && core.mode !== "PRIME_EDITING") return undefined;
  if (!core.hdr_design || !sample.hdr || sample.hdr.hdr_fraction <= 0) return undefined;
  const edits = core.hdr_design.intended_edits
    .map((edit) => {
      const cdnaPos = genomicToCdna(transcript, readIndexToGenomic(mapping, edit.reference_index));
      return cdnaPos === null ? null : { cdna_pos: cdnaPos, ref: edit.ref, alt: edit.alt };
    })
    .filter((e): e is { cdna_pos: number; ref: string; alt: string } => e !== null);
  if (edits.length === 0) return undefined;
  return {
    edits,
    efficiency: sample.hdr.hdr_fraction,
    label: core.mode === "PRIME_EDITING" ? "PE" : "HDR",
  };
}

async function sampleBiology(
  core: Omit<AnalysisCore, "samples">,
  sample: CoreSample,
  qc: RecordSample["qc"],
  target: AnalysisTarget,
  transcript: TranscriptStructure,
  located: LocatedCut,
  region: CutRegion | null,
  deps: BiologyDeps
): Promise<SampleBiology> {
  const { cutCdna, location } = located;
  const notes = [...located.notes];
  const mapping = mapReadToTranscript(core.reference.base_calls, transcript);
  const templated = templatedAllele(core, sample, transcript, mapping);
  let knockout: SampleBiology["knockout"] = null;
  if (cutCdna !== null && qc && sample.metric_state) {
    if (target.uniprot_accession && target.transcript_id) {
      knockout = await deps.engine.evaluateTrace({
        metric_state: sample.metric_state as TraceMetricState,
        qc_decision: qc,
        gene_symbol: target.gene_symbol ?? undefined,
        transcript_id: target.transcript_id,
        uniprot_accession: target.uniprot_accession,
        cut_site_cdna: cutCdna,
        templated_allele: templated,
      });
      if (core.mode === "BASE_EDITING" && templated && templated.edits.length > 1) {
        notes.push(
          `Protein shown with all ${templated.edits.length} converted positions converted; each position's own conversion is in the base conversion table`
        );
      }
    } else {
      notes.push("No UniProt accession; protein impact skipped");
    }
  }
  let edits: EditConsequence[] = [];
  if (mapping && core.mode === "BASE_EDITING" && sample.base_editing) {
    edits = baseEditConsequences(transcript, mapping, core.guide_hit, sample.base_editing);
  } else if (mapping && (core.mode === "HDR" || core.mode === "PRIME_EDITING") && core.hdr_design && sample.hdr) {
    const label = core.mode === "PRIME_EDITING" ? "Prime edit" : "Donor edit";
    edits = hdrConsequences(transcript, mapping, core.hdr_design, sample.hdr.hdr_fraction, label);
  } else if (!mapping && core.mode !== "KNOCKOUT") {
    notes.push("Codon changes need the transcript's genomic sequence");
  }
  if (mapping && deps.variants && edits.length > 0) {
    try {
      edits = await annotateKnownVariants(edits, transcript, mapping, deps.variants);
      const species = getSpecies(transcript.species);
      if (!species.clinvar) notes.push(`Known variants are from Ensembl Variation (${species.label}); ClinVar significance is human only`);
    } catch {
      notes.push("Known variants could not be looked up");
    }
  }
  return { cut_site_cdna: cutCdna, cut_location: location, cut_region: region, knockout, edits, notes };
}

async function annotateKnownVariants(
  edits: EditConsequence[],
  transcript: TranscriptStructure,
  mapping: NonNullable<ReturnType<typeof mapReadToTranscript>>,
  variants: VariantClient
): Promise<EditConsequence[]> {
  return Promise.all(
    edits.map(async (e) => {
      const pos = readIndexToChromosome(transcript, mapping, e.read_index);
      if (pos === null) return e;
      return { ...e, known_variants: await variants.variantsAt(transcript.chromosome, pos, pos, transcript.species) };
    })
  );
}

export async function buildRecordSamples(
  core: AnalysisCore,
  settings: AnalysisSettings,
  target: AnalysisTarget | null,
  transcript: TranscriptStructure | null,
  deps: BiologyDeps,
  copyNumber: number | null = null // copies of the locus in the cell line; null means 2
): Promise<RecordSample[]> {
  // Whether the cut lies in coding sequence decides whether reading frame means
  // anything for this edit, so it is settled before the samples are judged. A promoter
  // or intronic cut is not read in frames. UNMAPPED leaves it unknown.
  const { samples, ...coreWithoutSamples } = core;
  const located = transcript ? locateCut(coreWithoutSamples, transcript) : null;
  const cutLocation = located?.location ?? null;
  const cutInCoding = cutLocation === "UNMAPPED" || cutLocation === null ? null : cutLocation === "EXONIC";
  // The cut is the same for every sample, so the regulatory lookup is made once
  const annotated = transcript && located ? await annotateRegion(located.region, transcript, deps.regulation) : null;
  if (located && annotated?.note) located.notes.push(annotated.note);
  const evaluator = new SangerQcEvaluator({ sampleSource: settings.sample_source, copyNumber, cutInCoding });
  const rescue = new RescueProtocolCompiler();
  const paired = new PairedReadConcordanceGate();
  const out: RecordSample[] = [];
  for (const sample of samples) {
    if (sample.error || !sample.metric_state) {
      out.push({ ...sample, qc: null, biology: null });
      continue;
    }
    let qc: SangerQcDecision = evaluator.evaluate(sample.metric_state as TraceMetricState);
    const pair = sample.paired_read;
    const concordance = pair?.forward_fit && pair.reverse_fit ? paired.compare(pair.forward_fit, pair.reverse_fit) : null;
    if (concordance?.agree === false && qc.clone_action === "PICK_AND_EXPAND") {
      qc = {
        ...qc,
        clone_action: "RE_SEQUENCE",
        reasons: [...qc.reasons, `[paired_reads] ${concordance.issues[0].message}`],
      };
    }
    const biology =
      target && transcript && located
        ? await sampleBiology(coreWithoutSamples, sample, qc, target, transcript, located, annotated?.region ?? null, deps)
        : null;
    out.push({ ...sample, qc, biology, rescue: rescue.compileProtocol(qc), paired_concordance: concordance });
  }
  return out;
}
