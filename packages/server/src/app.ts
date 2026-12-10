import { ampliconTrack, ensemblProtein, proteinTrack, transcriptTrack } from "./features.js";
import type { AlleleStructure, PredictedModel, PrimerTemplate, SampleSource, SequenceContext } from "./contract.js";
import { genomicTrack, regionFromSpan, type GenomicRegion } from "./genomic.js";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LlmSafetyVerifier } from "@tracepulse/rules";
import {
  CellosaurusClient,
  GeneSuggestClient,
  EnsemblClient,
  llmConfigFromEnv,
  LLM_PRESETS,
  LlmNotConfiguredError,
  LlmReasoningClient,
  LlmRefusalError,
  PdbClient,
  plddtBand,
  ReasoningEngine,
  StructureClient,
  UniProtClient,
  RegulationClient,
  VariantClient,
  DEFAULT_SPECIES,
  getSpecies,
  SPECIES,
} from "@tracepulse/annotation";
import { buildRecordSamples, locateCut, resolveTarget, transcriptCoverage } from "./biology.js";
import { cellLineRecord, cutLocus, geneLocus } from "./cellline.js";
import { DepMapData } from "./depmap.js";
import type { ServerConfig } from "./config.js";
import type {
  AnalysisCore,
  AnalysisRecord,
  AnalysisSettings,
  EditingMode,
  HdrDesign,
  JobStage,
  JobStatus,
  LlmSettingsView,
} from "./contract.js";
import { JobRegistry } from "./jobs.js";
import { EngineError, runEngine } from "./python.js";
import { FileStore } from "./store.js";
import { readAppVersion, type SoftwareVersion } from "./version.js";
import { UsageLog } from "./usage.js";
import { cohortChecks, designChecks, retryPoorFits, structureEvidence } from "./gates.js";

/** A species from a request, as one TracePulse lists; anything else is read as human. */
function speciesParam(value: string | undefined): string {
  return getSpecies(value).id;
}

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export interface AppDeps {
  config: ServerConfig;
  store: FileStore;
  ensembl: EnsemblClient;
  uniprot: UniProtClient;
  pdb: PdbClient;
  engine: ReasoningEngine;
  variants: VariantClient;
  regulation: RegulationClient;
  structures: StructureClient;
  llm: LlmReasoningClient;
  cellosaurus: CellosaurusClient;
  genes: GeneSuggestClient;
  depmap: DepMapData;
  /** The version of the running code, stamped on every analysis it makes. */
  software: SoftwareVersion;
  /** Anonymous counts of analyses; null when switched off. */
  usage: UsageLog | null;
}

export function createDeps(config: ServerConfig): AppDeps {
  // Transcripts are cached on disk: Ensembl can take half a minute to serve one, the
  // answer only changes with a release, and a stored copy keeps the biology working when
  // Ensembl is slow or unreachable.
  const ensembl = new EnsemblClient({
    forceOffline: config.offline,
    cacheDir: path.join(config.dataDir, "cache", "transcripts"),
  });
  const uniprot = new UniProtClient({ forceOffline: config.offline });
  const software = readAppVersion();
  return {
    config,
    usage: config.usage
      ? new UsageLog({
          dataDir: config.dataDir,
          instance: config.public ? "public" : "private",
          version: software.version,
          geoDb: config.geoDb,
          examplesDir: config.examplesDir,
        })
      : null,
    store: new FileStore(config.dataDir),
    ensembl,
    uniprot,
    pdb: new PdbClient({ forceOffline: config.offline }),
    variants: new VariantClient({ forceOffline: config.offline }),
    regulation: new RegulationClient({ forceOffline: config.offline }),
    structures: new StructureClient({ forceOffline: config.offline }),
    cellosaurus: new CellosaurusClient({ forceOffline: config.offline }),
    genes: new GeneSuggestClient({ forceOffline: config.offline }),
    depmap: new DepMapData(path.join(config.dataDir, "depmap")),
    llm: new LlmReasoningClient(),
    software,
    engine: new ReasoningEngine({ ensemblClient: ensembl, uniprotClient: uniprot, forceOffline: config.offline }),
  };
}

const MODES: EditingMode[] = ["KNOCKOUT", "BASE_EDITING", "HDR", "PRIME_EDITING"];
const SAMPLE_SOURCES: SampleSource[] = ["CLONE", "POOL"];

/** The most common allele that is not the unedited one, or undefined when there is none. */
export function dominantEditedAllele<T extends { shift: number; kind?: string; efficiency: number }>(
  alleles: readonly T[]
): T | undefined {
  const edited = alleles.filter((a) => (a.kind ? a.kind !== "wild_type" : a.shift !== 0));
  return [...edited].sort((a, b) => b.efficiency - a.efficiency)[0];
}

/**
 * The model name, from whatever the user pasted.
 *
 * A provider's catalogue page carries the model name in its path, so pasting the page
 * URL is an easy mistake: https://openrouter.ai/nvidia/nemotron-3-super-120b-a12b:free
 * is the page for the model `nvidia/nemotron-3-super-120b-a12b:free`. The name itself
 * contains slashes, so the path is kept whole rather than cut to its last segment.
 */
export function modelNameFrom(raw: string): string {
  const value = raw.trim();
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const path = new URL(value).pathname.replace(/^\/+/, "").replace(/^models\//, "").replace(/\/+$/, "");
    return path || value;
  } catch {
    return value;
  }
}
const safeName = (name: string, index: number): string =>
  `${String(index).padStart(3, "0")}_${path.basename(name).replace(/[^\w.-]/g, "_")}`;

function requireAb1(fileName: string): void {
  if (!/\.ab1$/i.test(fileName)) {
    throw new HttpError(400, "NOT_AB1", `${fileName} is not an .ab1 file`);
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store } = deps;
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
  // A public server takes one plate (96 reads and their references) of reads no larger than an .ab1 gets
  const limits = config.public
    ? { fileSize: 5 * 1024 * 1024, files: 100, fields: 50 }
    : { fileSize: 25 * 1024 * 1024, files: 400, fields: 50 };
  await app.register(multipart, { limits });

  // The written assessment needs a model and a key, which a public server does not offer.
  // Match the resolved route pattern, not req.url: the raw URL can be percent-encoded
  // (/api/%6Clm/settings) to slip past a string check yet still route to the handler.
  if (config.public) {
    app.addHook("preHandler", async (req) => {
      const route = req.routeOptions?.url ?? "";
      if (route.startsWith("/api/llm/") || route.endsWith("/assessment")) {
        throw new HttpError(403, "NOT_ON_PUBLIC_SERVER", "The written assessment is not available on the public server");
      }
    });
  }

  /** What a client is told about an error, whether in a response or in a failed job's status. */
  const publicError = (err: unknown): NonNullable<JobStatus["error"]> => {
    if (err instanceof HttpError || err instanceof EngineError) {
      return { status: err.status, code: err.code, message: err.message };
    }
    // An unexpected error can carry a stack, a file path or a library's internals in its message;
    // log it on the server and hand the client a generic one.
    const e = err as Error & { statusCode?: number };
    const status = e.statusCode ?? 500;
    if (status >= 500) {
      console.error("Unhandled error:", err);
      return { status, code: "INTERNAL", message: "Something went wrong on the server." };
    }
    return { status, code: "BAD_REQUEST", message: e.message };
  };

  app.setErrorHandler((err, _req, reply) => {
    const { status, code, message } = publicError(err);
    reply.code(status).send({ error: { code, message } });
  });

  /** Analyses running after their request was answered (src/jobs.ts). */
  const jobs = new JobRegistry();

  /** A required string body field; rejects non-strings so they cannot reach child_process.spawn. */
  const strField = (v: unknown, name: string): string => {
    if (typeof v !== "string" || v === "") throw new HttpError(400, "MISSING_FIELD", `${name} is required`);
    return v;
  };

  app.get("/api/health", async () => ({ ok: true }));

  /** What kind of server this is, so the UI can show its notice and keep its own history. */
  app.get("/api/site", async () => ({
    public: config.public,
    retention_days: config.public ? config.retentionDays : null,
    // Imprint and privacy notice are the host institution's pages; the citation link is the operator's
    imprint_url: process.env.TRACEPULSE_IMPRINT_URL || null,
    privacy_url: process.env.TRACEPULSE_PRIVACY_URL || null,
    cite_url: process.env.TRACEPULSE_CITE_URL || null,
    // Where the source is published; until then a public server says when it will be
    source_url: process.env.TRACEPULSE_SOURCE_URL || null,
  }));

  app.post("/api/uploads/reference", async (req) => {
    let token: string | null = null;
    let fileName = "";
    // One reference per request; take the first file and stop, so extra parts cannot orphan files in tmp/.
    for await (const part of req.parts({ limits: { files: 1 } })) {
      if (part.type === "file") {
        requireAb1(part.filename);
        fileName = part.filename;
        token = await store.saveReferenceUpload(await part.toBuffer());
        break;
      }
    }
    if (!token) throw new HttpError(400, "MISSING_FILE", "Upload a reference .ab1 file");
    return { token, file_name: fileName };
  });

  const referenceFor = async (token: unknown): Promise<string> => {
    if (typeof token !== "string" || !(await store.hasReference(token))) {
      throw new HttpError(404, "UNKNOWN_TOKEN", "Reference upload not found; upload it again");
    }
    return store.referencePath(token);
  };

  /** The species a target can come from, for the form's picker. */
  app.get("/api/species", async () => SPECIES);

  /** Genes of the chosen species matching what is typed so far; empty offline or if MyGene fails. */
  app.get<{ Querystring: { q?: string; species?: string } }>("/api/genes/suggest", async (req) => {
    const suggestions = await deps.genes.suggest(req.query.q ?? "", speciesParam(req.query.species)).catch(() => []);
    return { suggestions };
  });

  app.post("/api/checks/guide", async (req) => {
    const body = (req.body ?? {}) as { token?: string; guide?: string; pam?: string };
    const ref = await referenceFor(body.token);
    const guide = strField(body.guide, "guide");
    const pam = typeof body.pam === "string" && body.pam ? body.pam : "NGG";
    const out = await runEngine(config, ["guide", "--reference", ref, `--guide=${guide}`, `--pam=${pam}`]);
    const { base_calls: _bases, ...reference } = out.reference;
    void _bases;
    return { guide_hit: out.guide_hit, reference };
  });

  /** The rule engine's design checks while the form is filled in, before any trace is uploaded. */
  /**
   * How many of the gene's transcripts the guide's cut reaches. Available while the
   * analysis is being set up, since the guide is located in the gene rather than in a read.
   */
  app.get<{ Querystring: { target?: string; guide?: string; species?: string } }>("/api/checks/transcripts", async (req) => {
    const target = (req.query.target ?? "").trim();
    const guide = (req.query.guide ?? "").trim().toUpperCase();
    if (!target || !guide) throw new HttpError(400, "MISSING_FIELD", "A gene and a guide are both needed");
    if (config.offline) return { coverage: null, note: null, message: "Transcripts are not looked up in offline mode" };
    try {
      const result = await transcriptCoverage(target, guide, deps, speciesParam(req.query.species));
      if (!result) {
        return {
          coverage: null,
          note: null,
          message: "The guide was not found once in this gene, so its cut could not be placed",
        };
      }
      return { ...result, message: null };
    } catch (err) {
      return { coverage: null, note: null, message: `Transcripts could not be loaded: ${(err as Error).message}` };
    }
  });

  app.post("/api/checks/design", async (req) => {
    const body = (req.body ?? {}) as {
      token?: string; guide?: string; pam?: string; mode?: string; donor?: string; pegrna_extension?: string;
      editor?: string; window_start?: number; window_end?: number;
    };
    const ref = await referenceFor(body.token);
    const guide = strField(body.guide, "guide");
    const mode = (body.mode || "KNOCKOUT") as EditingMode;
    if (!MODES.includes(mode)) throw new HttpError(400, "BAD_REQUEST", `mode must be one of ${MODES.join(", ")}`);
    const pam = typeof body.pam === "string" && body.pam ? body.pam : "NGG";
    const out = await runEngine(config, ["guide", "--reference", ref, `--guide=${guide}`, `--pam=${pam}`]);
    // A donor or extension the engine rejects has its own field error; check the guide alone then
    let hdrDesign: HdrDesign | null = null;
    if (mode === "HDR" && typeof body.donor === "string" && body.donor) {
      hdrDesign = await runEngine(config, ["donor", "--reference", ref, `--donor=${body.donor}`]).then((r) => r.design, () => null);
    }
    if (mode === "PRIME_EDITING" && typeof body.pegrna_extension === "string" && body.pegrna_extension) {
      hdrDesign = await runEngine(config, ["pegrna", "--reference", ref, `--guide=${guide}`, `--pam=${pam}`, `--extension=${body.pegrna_extension}`])
        .then((r) => r.peg_design.edit, () => null);
    }
    const issues = designChecks({
      mode,
      guide_hit: out.guide_hit,
      pam,
      reference: out.reference.base_calls,
      hdr_design: hdrDesign,
      base_editor: mode === "BASE_EDITING"
        ? { type: body.editor === "ABE" ? "ABE" : "CBE", window_start: Number(body.window_start ?? 4), window_end: Number(body.window_end ?? 8) }
        : null,
    });
    return { issues };
  });

  /** The form's cell line: Cellosaurus identity, and with a target, DepMap copy number and essentiality. */
  app.get<{ Querystring: { q?: string; target?: string; copies?: string; species?: string } }>("/api/checks/cell-line", async (req) => {
    const q = req.query.q?.trim();
    if (!q) throw new HttpError(400, "MISSING_FIELD", "q is required");
    const species = speciesParam(req.query.species);
    const gene = req.query.target?.trim() ? await geneLocus(req.query.target, config.offline, species) : null;
    const copies = req.query.copies ? Number(req.query.copies) : null;
    return cellLineRecord(q, gene?.symbol ?? null, gene?.locus ?? null, Number.isFinite(copies) ? copies : null, deps, species);
  });

  app.post("/api/checks/donor", async (req) => {
    const body = (req.body ?? {}) as { token?: string; donor?: string };
    const ref = await referenceFor(body.token);
    const donor = strField(body.donor, "donor");
    const out = await runEngine(config, ["donor", "--reference", ref, `--donor=${donor}`]);
    return { design: out.design };
  });

  app.post("/api/checks/pegrna", async (req) => {
    const body = (req.body ?? {}) as { token?: string; guide?: string; pam?: string; extension?: string };
    const ref = await referenceFor(body.token);
    const guide = strField(body.guide, "guide");
    const extension = strField(body.extension, "extension");
    const pam = typeof body.pam === "string" && body.pam ? body.pam : "NGG";
    const out = await runEngine(config, [
      "pegrna", "--reference", ref, `--guide=${guide}`, `--pam=${pam}`, `--extension=${extension}`,
    ]);
    return { peg_design: out.peg_design };
  });

  app.post("/api/analyses", async (req, reply) => {
    const id = store.newId(config.public);
    const dir = await store.createAnalysisDir(id);
    const fields: Record<string, string> = {};
    let referencePath: string | null = null;
    let referenceName = "";
    let reverseReferencePath: string | null = null;
    let reverseReferenceName = "";
    const samples: { sample_id: string; path: string; file_name: string }[] = [];
    let index = 0;
    // One anonymous line per run (src/usage.ts). The address is the one nginx saw; it is not stored.
    // Read now: a background run counts itself after the request has been answered.
    const realIp = req.headers["x-real-ip"];
    const visitorIp = (Array.isArray(realIp) ? realIp[0] : realIp) || req.ip || null;
    const countRun = async (ok: boolean): Promise<void> => {
      if (!deps.usage || samples.length === 0) return;
      await deps.usage.record({
        ip: visitorIp,
        mode: fields.mode || "KNOCKOUT",
        editor: fields.mode === "BASE_EDITING" ? (fields.editor === "ABE" ? "ABE" : "CBE") : null,
        twoGuides: (fields.mode || "KNOCKOUT") === "KNOCKOUT" && Boolean(fields.guide2?.trim()),
        sampleFiles: samples.map((s) => s.path),
        reverse: Boolean(reverseReferencePath),
        ok,
      });
    };
    /** Removes what a run that did not finish left behind, after counting it. */
    const abandon = async (): Promise<void> => {
      // Before the uploads go: the count needs to see whether they were the examples
      await countRun(false);
      await fs.rm(dir, { recursive: true, force: true });
    };
    // The uploads are read and the fields checked before anything is answered, so a request
    // that cannot run is refused at once whether or not it asked to run in the background.
    let run: (onStage: (stage: JobStage) => void) => Promise<void>;
    try {
      for await (const part of req.parts()) {
        if (part.type === "file") {
          requireAb1(part.filename);
          const target = path.join(dir, "uploads", safeName(part.filename, index++));
          await fs.writeFile(target, await part.toBuffer());
          if (part.fieldname === "reference") {
            referencePath = target;
            referenceName = part.filename;
          } else if (part.fieldname === "reference_reverse") {
            reverseReferencePath = target;
            reverseReferenceName = part.filename;
          } else if (part.fieldname === "samples") {
            samples.push({ sample_id: `s${samples.length + 1}`, path: target, file_name: part.filename });
          }
        } else {
          fields[part.fieldname] = String(part.value ?? "");
        }
      }
      if (!referencePath && fields.reference_token) {
        const tokenPath = await referenceFor(fields.reference_token);
        referencePath = path.join(dir, "uploads", "reference.ab1");
        referenceName = fields.reference_name || "reference.ab1";
        await fs.copyFile(tokenPath, referencePath);
      }
      if (!referencePath) throw new HttpError(400, "MISSING_FIELD", "A reference .ab1 file is required");
      if (samples.length === 0) throw new HttpError(400, "MISSING_FIELD", "At least one edited .ab1 file is required");
      if (!fields.guide) throw new HttpError(400, "MISSING_FIELD", "guide is required");
      const mode = (fields.mode || "KNOCKOUT") as EditingMode;
      if (!MODES.includes(mode)) throw new HttpError(400, "BAD_REQUEST", `mode must be one of ${MODES.join(", ")}`);
      if (mode === "HDR" && !fields.donor) throw new HttpError(400, "MISSING_FIELD", "HDR needs a donor sequence");
      if (mode === "PRIME_EDITING" && !fields.pegrna_extension) {
        throw new HttpError(400, "MISSING_FIELD", "Prime editing needs the pegRNA 3' extension");
      }

      // Asked once the reads are added: the rule engine judges a clone and a pool of edited cells differently
      const sampleSource = fields.sample_source as SampleSource;
      if (!SAMPLE_SOURCES.includes(sampleSource)) {
        throw new HttpError(400, "MISSING_FIELD", `sample_source is required: ${SAMPLE_SOURCES.join(" or ")}`);
      }

      const settings: AnalysisSettings = {
        guide: fields.guide,
        guide2: mode === "KNOCKOUT" && fields.guide2?.trim() ? fields.guide2.trim() : null,
        pam: fields.pam || "NGG",
        base_editor:
          mode === "BASE_EDITING"
            ? {
                type: fields.editor === "ABE" ? "ABE" : "CBE",
                window_start: Number(fields.window_start || 4),
                window_end: Number(fields.window_end || 8),
              }
            : null,
        donor_sequence: mode === "HDR" ? fields.donor : null,
        pegrna_extension: mode === "PRIME_EDITING" ? fields.pegrna_extension : null,
        sample_source: sampleSource,
        cell_line: fields.cell_line?.trim() || null,
        locus_copies: fields.locus_copies?.trim() ? Number(fields.locus_copies) : null,
        uniprot: fields.uniprot?.trim() || null,
      };
      if (settings.locus_copies !== null && settings.locus_copies !== undefined && !(Number.isInteger(settings.locus_copies) && settings.locus_copies >= 1 && settings.locus_copies <= 8)) {
        throw new HttpError(400, "BAD_REQUEST", "locus_copies must be a whole number from 1 to 8");
      }
      const request = {
        reference_path: referencePath,
        samples,
        guide: settings.guide,
        guide2: settings.guide2,
        pam: settings.pam,
        mode,
        base_editor: settings.base_editor,
        donor_sequence: settings.donor_sequence,
        pegrna_extension: settings.pegrna_extension,
        reverse_reference_path: reverseReferencePath,
      };
      const requestPath = path.join(dir, "request.json");
      await fs.writeFile(requestPath, JSON.stringify(request));
      run = async (onStage) => {
        // Waiting for a free engine is a stage of its own; `then` names the one that follows it
        const engineStage = (then: JobStage) => (waiting: boolean) => onStage(waiting ? "queued" : then);
        onStage("engine");
        await runEngine(config, ["analyze", "--request", requestPath, "--out-dir", dir], engineStage("engine"));
        const core: AnalysisCore = JSON.parse(await fs.readFile(path.join(dir, "core.json"), "utf-8"));
        core.reference.file_name = referenceName || core.reference.file_name;
        onStage("refit");
        await retryPoorFits(core, request, dir, config, engineStage("refit"));
        if (core.reverse_reference) core.reverse_reference.file_name = reverseReferenceName || core.reverse_reference.file_name;

        onStage("target");
        const { target, transcript } = await resolveTarget(
          fields.target?.trim() || undefined,
          fields.uniprot?.trim() || undefined,
          deps,
          speciesParam(fields.species)
        );
        const species = target?.species ?? DEFAULT_SPECIES;
        // The cut on the chromosome, or the gene's midpoint when the read cannot be placed
        const locus = !settings.cell_line || !transcript
          ? null
          : cutLocus(transcript, core.reference.base_calls, core.guide_hit.cut_index) ??
            (await geneLocus(transcript.transcript_id, config.offline, species))?.locus ??
            null;
        if (settings.cell_line) onStage("cell_line");
        const cellLine = settings.cell_line
          ? await cellLineRecord(settings.cell_line, transcript?.gene_symbol ?? null, locus, settings.locus_copies ?? null, deps, species)
          : null;
        // Copies set by hand apply even without a named cell line
        const copies = cellLine ? cellLine.genotype_copies : settings.locus_copies ?? null;
        onStage("samples");
        const recordSamples = await buildRecordSamples(core, settings, target, transcript, deps, copies);
        onStage("checks");
        const coverage = target?.gene_symbol
          ? await transcriptCoverage(target.gene_symbol, settings.guide, deps, species).catch(() => null)
          : null;
        const { samples: _omit, ...coreWithoutSamples } = core;
        void _omit;
        const record: AnalysisRecord = {
          id,
          name: fields.name?.trim() || `${target?.gene_symbol ?? "Analysis"} · ${new Date().toISOString().slice(0, 10)}`,
          created_at: new Date().toISOString(),
          software: deps.software,
          mode,
          settings,
          target,
          core: coreWithoutSamples,
          samples: recordSamples,
          design_checks: designChecks({
            mode,
            guide_hit: core.guide_hit,
            pam: core.pam,
            reference: core.reference.base_calls,
            hdr_design: core.hdr_design,
            base_editor: settings.base_editor,
          }),
          cohort_issues: cohortChecks(recordSamples, mode, sampleSource),
          cell_line: cellLine,
          transcript_coverage: coverage,
        };
        onStage("saving");
        await store.saveRecord(record);
        await countRun(true);
      };
    } catch (err) {
      await abandon();
      throw err;
    }

    const attempt = async (onStage: (stage: JobStage) => void): Promise<void> => {
      try {
        await run(onStage);
      } catch (err) {
        await abandon();
        throw err;
      }
    };

    // `Prefer: respond-async` (RFC 7240): answer with the ID now and run in the background;
    // GET /api/analyses/:id/status then says how far it is. Without it the answer waits.
    if (/\brespond-async\b/i.test(String(req.headers.prefer ?? ""))) {
      jobs.start(id);
      void attempt((stage) => jobs.stage(id, stage)).then(
        () => jobs.finish(id),
        (err) => jobs.fail(id, publicError(err))
      );
      reply.code(202);
      return { id, status: "running" };
    }
    await attempt(() => {});
    reply.code(201);
    return { id };
  });

  /** How far a background analysis is. One that is saved is done, whoever ran it and whenever. */
  app.get<{ Params: { id: string } }>("/api/analyses/:id/status", async (req): Promise<JobStatus> => {
    const job = jobs.get(req.params.id);
    if (job) return job;
    if (await store.getRecord(req.params.id)) return { status: "done", stage: null };
    throw new HttpError(404, "NOT_FOUND", "This analysis is no longer running. Please start it again.");
  });

  app.get("/api/analyses", async () => {
    // Nobody signs in on a public server, so a list would show everyone's analyses to everyone
    if (config.public) throw new HttpError(403, "NOT_ON_PUBLIC_SERVER", "The public server does not list analyses");
    return store.list();
  });

  app.get<{ Params: { id: string } }>("/api/analyses/:id", async (req) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    return record;
  });

  /** The .ab1 files an analysis was run with, so the form can load them to run it again. */
  app.get<{ Params: { id: string } }>("/api/analyses/:id/inputs", async (req) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    return store.inputsFor(record);
  });

  app.get<{ Params: { id: string; name: string } }>("/api/analyses/:id/inputs/:name", async (req, reply) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    const content = await store.readInput(record, req.params.name);
    if (!content) throw new HttpError(404, "NOT_FOUND", "File not found");
    reply.type("application/octet-stream");
    return content;
  });

  app.get<{ Params: { id: string; name: string } }>("/api/analyses/:id/traces/:name", async (req, reply) => {
    const raw = await store.readTrace(req.params.id, decodeURIComponent(req.params.name));
    if (!raw) throw new HttpError(404, "NOT_FOUND", "Trace not found");
    reply.type("application/json");
    return raw;
  });


  /** The genome around the cut, or why it is not available. */
  async function genomicRegionFor(record: AnalysisRecord): Promise<{ region: GenomicRegion | null; note: string | null }> {
    const target = record.target;
    if (!target) return { region: null, note: "No gene was given, so the genome around the cut is not known" };
    const name = target.gene_symbol ?? target.query;
    try {
      const { gene, span, span_start } = await deps.ensembl.getGeneTranscripts(name, target.species);
      const region = regionFromSpan(record, gene, span, span_start);
      if (region) return { region, note: null };
      return { region: null, note: `The guide does not match the ${name} genomic sequence exactly once` };
    } catch (err) {
      return { region: null, note: `The genomic sequence of ${name} could not be loaded: ${(err as Error).message}` };
    }
  }

  app.get<{ Params: { id: string }; Querystring: { sample?: string; protein?: string } }>(
    "/api/analyses/:id/sequence",
    async (req) => {
      const record = await store.getRecord(req.params.id);
      if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
      const sample = record.samples.find((s) => s.sample_id === req.query.sample) ?? record.samples[0] ?? null;
      const notes: string[] = [];
      let transcript = null;
      if (record.target?.transcript_id) {
        transcript = await deps.ensembl.getTranscriptStructure(record.target.transcript_id).catch(() => null);
        if (!transcript) notes.push("Transcript could not be loaded");
      }
      const ctx: SequenceContext = { amplicon: ampliconTrack(record, sample, transcript), genomic: null, transcript: null, protein: null, notes };
      if (record.target) {
        const genomic = await genomicRegionFor(record);
        if (genomic.region) ctx.genomic = genomicTrack(genomic.region);
        else if (genomic.note) notes.push(genomic.note);
      }
      if (!transcript) return ctx;
      const cutCdna = sample?.biology?.cut_site_cdna ?? locateCut(record.core, transcript).cutCdna;
      ctx.transcript = transcriptTrack(transcript, cutCdna, record.core.guide_hit.guide);

      const knockout = sample?.biology?.knockout;
      const dominant = knockout && !knockout.gated ? knockout.alleles.find((a) => a.ptc_detected) ?? null : null;
      const cutResidue = cutCdna !== null && cutCdna >= transcript.cds_start! ? Math.floor((cutCdna - transcript.cds_start!) / 3) + 1 : null;
      const source = req.query.protein ?? "ensembl";
      if (source.startsWith("pdb:")) {
        const [pdbId, entityId] = source.slice(4).split("_");
        if (!/^[0-9][A-Za-z0-9]{3}$/.test(pdbId)) throw new HttpError(400, "BAD_REQUEST", "Not a PDB id");
        const entities = await deps.pdb.getEntities(pdbId).catch((e: Error) => {
          notes.push(`PDB ${pdbId}: ${e.message}`);
          return [];
        });
        const entity = entities.find((e) => e.entity_id === entityId) ?? entities[0];
        if (entity) {
          const full = ensemblProtein(transcript);
          const offset = full.indexOf(entity.sequence.slice(0, 30));
          const shift = (r: number | null) => (r !== null && offset >= 0 ? r - offset : null);
          ctx.protein = proteinTrack(`PDB ${entity.pdb_id} · entity ${entity.entity_id}`, entity.sequence, [], shift(cutResidue), shift(dominant?.ptc_residue_index ?? null));
          if (offset < 0) notes.push("PDB chain could not be aligned to the Ensembl protein");
        }
        return ctx;
      }
      let features: import("@tracepulse/annotation").UniProtFeature[] = [];
      if (record.target?.uniprot_accession) {
        const annotation = await deps.uniprot.getProteinDomains(record.target.uniprot_accession).catch(() => null);
        if (annotation) {
          features = [...annotation.domains, ...annotation.topological_domains, ...annotation.transmembrane_regions, ...annotation.motifs];
          if (annotation.signal_peptide) features.push(annotation.signal_peptide);
        }
      }
      ctx.protein = proteinTrack(`${transcript.gene_symbol} protein`, ensemblProtein(transcript), features, cutResidue, dominant?.ptc_residue_index ?? null);
      return ctx;
    }
  );

  /** What model the assessment will use. The stored API key is never returned. */
  app.get("/api/llm/settings", async (): Promise<LlmSettingsView> => {
    const stored = await store.getLlmSettings();
    const env = llmConfigFromEnv();
    return {
      provider: stored?.provider ?? env.provider,
      base_url: stored?.base_url ?? env.base_url ?? null,
      model: stored?.model ?? env.model ?? null,
      api_key_set: Boolean(stored?.api_key || env.api_key || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
      from_environment: !stored,
      updated_at: stored?.updated_at ?? null,
      presets: LLM_PRESETS,
    };
  });

  /**
   * Save the model settings. The key is written to the data directory, readable only by
   * the user running the server, and is not sent back. Sending api_key as an empty
   * string clears the stored key, which is what a local endpoint wants.
   */
  app.put("/api/llm/settings", async (req): Promise<LlmSettingsView> => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const provider = body.provider === "openai_compatible" ? "openai_compatible" : "anthropic";
    const baseUrl = typeof body.base_url === "string" ? body.base_url.trim() : "";
    const model = modelNameFrom(typeof body.model === "string" ? body.model : "");
    if (provider === "openai_compatible") {
      if (!baseUrl) throw new HttpError(400, "MISSING_FIELD", "This provider needs a base URL");
      if (!/^https?:\/\//i.test(baseUrl)) throw new HttpError(400, "BAD_REQUEST", "The base URL must start with http:// or https://");
      if (!model) throw new HttpError(400, "MISSING_FIELD", "This provider needs a model name");
    }
    const previous = await store.getLlmSettings();
    // An absent api_key keeps the stored one; an empty string clears it.
    const apiKey =
      body.api_key === undefined ? previous?.api_key ?? null : String(body.api_key).trim() || null;
    await store.saveLlmSettings({
      provider,
      base_url: baseUrl || null,
      model: model || null,
      api_key: apiKey,
      updated_at: new Date().toISOString(),
    });
    deps.llm.setConfig({ provider, base_url: baseUrl || null, model: model || null, api_key: apiKey });
    return {
      provider,
      base_url: baseUrl || null,
      model: model || null,
      api_key_set: Boolean(apiKey),
      from_environment: false,
      updated_at: new Date().toISOString(),
      presets: LLM_PRESETS,
    };
  });

  /** Forget the saved settings and fall back to the environment. */
  app.delete("/api/llm/settings", async () => {
    await store.clearLlmSettings();
    deps.llm.setConfig(llmConfigFromEnv());
    return { ok: true };
  });

  app.post<{ Params: { id: string; sampleId: string } }>("/api/analyses/:id/samples/:sampleId/assessment", async (req) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    const sample = record.samples.find((s) => s.sample_id === req.params.sampleId);
    if (!sample) throw new HttpError(404, "NOT_FOUND", "Sample not found");
    const report = sample.biology?.knockout;
    if (!report || report.gated) {
      throw new HttpError(409, "NOT_ASSESSABLE", "An assessment is written only for samples that passed QC and have a gene target");
    }
    if (config.offline) throw new HttpError(503, "LLM_NOT_CONFIGURED", "The model cannot be reached in offline mode");
    const stored = await store.getLlmSettings();
    if (stored) {
      deps.llm.setConfig({
        provider: stored.provider,
        base_url: stored.base_url,
        model: stored.model,
        api_key: stored.api_key,
      });
    }
    // The rule engine's structure evidence joins the facts, so the grounding check covers it too
    const model = await deps.structures.getAlphaFoldStructure(report.uniprot_accession).catch(() => null);
    const evidence = model?.plddt.length ? structureEvidence(report, model.plddt) : null;
    const prompt = deps.engine.buildLlmPrompt(
      report,
      evidence
        ? {
            structure: {
              model: model!.id,
              cut_residue_plddt: evidence.cut_residue_plddt,
              folded_core_retained: evidence.folded_core_retained,
              rule_notes: evidence.notes.map((n) => n.message),
            },
          }
        : {}
    );
    let result;
    try {
      result = await deps.llm.writeAssessment(prompt);
    } catch (err) {
      if (err instanceof LlmNotConfiguredError) throw new HttpError(503, "LLM_NOT_CONFIGURED", err.message);
      if (err instanceof LlmRefusalError) throw new HttpError(422, "LLM_REFUSED", err.message);
      throw err;
    }
    const check = new LlmSafetyVerifier().verifyOutput(prompt.facts, result.text);
    sample.assessment = {
      text: result.text,
      model: result.model,
      created_at: new Date().toISOString(),
      grounded: check.safe,
      issues: check.issues,
    };
    await store.saveRecord(record);
    return sample.assessment;
  });

  app.get<{ Params: { id: string } }>("/api/analyses/:id/primers", async (req) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    const ref = await store.referencePathFor(record.id);
    if (!ref) throw new HttpError(404, "NOT_FOUND", "The reference read for this analysis is not stored");
    const args = ["primers", "--reference", ref, "--guide", record.core.guide_hit.guide, "--pam", record.settings.pam];
    const fromRead = (note: string | null): PrimerTemplate => ({
      source: "read",
      name: `Reference read · ${record.core.reference.file_name ?? "reference"}`,
      length: record.core.reference.base_calls.length,
      note,
    });
    const { region, note } = await genomicRegionFor(record);
    if (!region) {
      const out = await runEngine(config, args);
      return { primer_pairs: out.primer_pairs, template: fromRead(note) };
    }
    // Design on the genome around the cut, so the primers can sit outside the current amplicon
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tracepulse-primers-"));
    try {
      const file = path.join(dir, "template.txt");
      await fs.writeFile(file, region.sequence);
      try {
        const out = await runEngine(config, [...args, "--template", file]);
        const template: PrimerTemplate = { source: "genomic", name: genomicTrack(region).name, length: region.sequence.length, note: null };
        return { primer_pairs: out.primer_pairs, template };
      } catch (err) {
        if (!(err instanceof EngineError)) throw err;
        const out = await runEngine(config, args);
        return { primer_pairs: out.primer_pairs, template: fromRead(`Primers could not be designed on the genomic region: ${err.message}`) };
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { sample?: string } }>("/api/analyses/:id/structures", async (req) => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    const uniprot = record.target?.uniprot_accession ?? null;
    const [structures, model] = uniprot
      ? await Promise.all([
          deps.pdb.findStructures(uniprot).catch(() => []),
          deps.structures.getAlphaFoldStructure(uniprot).catch(() => null),
        ])
      : [[], null];
    let predicted: PredictedModel | null = null;
    if (model?.model_url) {
      const sample = record.samples.find((s) => s.sample_id === req.query.sample);
      const knockout = sample?.biology?.knockout;
      const assessed = knockout && !knockout.gated ? knockout : null;
      const cutResidue = assessed ? assessed.domain_disruption.cut_residue_index : null;
      const ptc = assessed?.alleles.find((a) => a.ptc_detected)?.ptc_residue_index ?? null;
      const score = cutResidue !== null ? model.plddt[cutResidue - 1] ?? null : null;
      predicted = {
        source: model.source,
        id: model.id,
        model_url: model.model_url,
        mean_plddt: model.mean_plddt,
        cut_residue: cutResidue,
        cut_residue_plddt: score,
        cut_residue_band: score !== null ? plddtBand(score) : null,
        ptc_residue: ptc,
        rule_notes: assessed ? structureEvidence(assessed, model.plddt).notes : [],
      };
    }
    return { uniprot, structures, predicted };
  });

  app.get<{ Params: { id: string }; Querystring: { sample?: string } }>("/api/analyses/:id/structures/allele", async (req): Promise<AlleleStructure> => {
    const record = await store.getRecord(req.params.id);
    if (!record) throw new HttpError(404, "NOT_FOUND", "Analysis not found");
    const sample = record.samples.find((s) => s.sample_id === req.query.sample);
    if (!sample) throw new HttpError(404, "NOT_FOUND", "Sample not found");
    const knockout = sample.biology?.knockout;
    // The most common edited allele, of whatever kind. Filtering on a length change alone
    // sent a rare indel byproduct for prediction while the prime edit or knock-in, which
    // changes bases without changing length, was never folded at all.
    const top = knockout && !knockout.gated ? dominantEditedAllele(knockout.alleles) : undefined;
    const empty = { allele: null, frequency: null, residues: null, model: null, cut_residue: null, ptc_residue: null };
    if (!top) return { ...empty, message: "No edited allele with a translated protein" };
    const protein = top.mutant_protein_sequence.replace(/\*.*$/, "");
    const base = {
      ...empty,
      allele: top.shift_str,
      frequency: top.efficiency,
      residues: protein.length,
      cut_residue: top.cut_residue_index,
      ptc_residue: top.ptc_residue_index,
    };
    if (config.offline) return { ...base, message: "Structure prediction is off in offline mode" };
    try {
      const model = await deps.structures.getEsmFoldStructure(protein);
      if (!model?.pdb_data) return { ...base, message: "ESMFold returned no model" };
      return {
        ...base,
        model: { id: model.id, source: "ESMFold", pdb_data: model.pdb_data, mean_plddt: model.mean_plddt },
        message: null,
      };
    } catch (err) {
      return { ...base, message: (err as Error).message };
    }
  });

  return app;
}
