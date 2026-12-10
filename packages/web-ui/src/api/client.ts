import { getSite } from "../lib/publicSite";
import type { AlleleStructure, AnalysisInput, AnalysisRecord, CellLineRecord, DesignCheckInput, GeneSuggestion, Issue, AnalysisSummary, GuideHit, HdrDesign, JobStage, JobStatus, LlmAssessment, LlmSettingsView, PegDesign, PredictedModel, PrimerPair, PrimerTemplate, SequenceContext, Species, TranscriptCoverageReply, ViewerTrace } from "./types";

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

// Vite's `base` ("/" in development, "/tracepulse/" when built for the lab
// server). API paths below are written from the root; this puts them under
// the same prefix as the page, so a sub-path deployment reaches its own API.
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + url, init);
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? `Request failed (${res.status})`);
  }
  return body as T;
}

const postJson = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  // A public server keeps no history, so there is nothing to list
  listAnalyses: async () => ((await getSite()).public ? [] : request<AnalysisSummary[]>("/api/analyses")),
  getAnalysis: (id: string) => request<AnalysisRecord>(`/api/analyses/${encodeURIComponent(id)}`),
  getTrace: (id: string, file: string) =>
    request<ViewerTrace>(`/api/analyses/${encodeURIComponent(id)}/traces/${encodeURIComponent(file)}`),
  listInputs: (id: string) => request<AnalysisInput[]>(`/api/analyses/${encodeURIComponent(id)}/inputs`),
  /** One .ab1 file an analysis was run with, as a File under the name it was uploaded with. */
  getInput: async (id: string, input: AnalysisInput): Promise<File> => {
    const res = await fetch(`${BASE}/api/analyses/${encodeURIComponent(id)}/inputs/${encodeURIComponent(input.name)}`);
    if (!res.ok) throw new ApiError(res.status, "HTTP_ERROR", `Could not load ${input.file_name} (${res.status})`);
    return new File([await res.blob()], input.file_name);
  },
  uploadReference: (file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    return request<{ token: string; file_name: string }>("/api/uploads/reference", { method: "POST", body: form });
  },
  checkGuide: (token: string, guide: string, pam = "NGG") =>
    request<{ guide_hit: GuideHit; reference: { sample_id: string; length: number } }>("/api/checks/guide", postJson({ token, guide, pam })),
  checkDesign: (input: DesignCheckInput) => request<{ issues: Issue[] }>("/api/checks/design", postJson({ ...input })),
  listSpecies: () => request<Species[]>("/api/species"),
  checkCellLine: (q: string, target: string, copies: string, species: string) =>
    request<CellLineRecord>(`/api/checks/cell-line?${new URLSearchParams({ q, ...(target ? { target, species } : {}), ...(copies ? { copies } : {}) })}`),
  checkDonor: (token: string, donor: string) => request<{ design: HdrDesign }>("/api/checks/donor", postJson({ token, donor })),
  checkPegrna: (token: string, guide: string, extension: string, pam = "NGG") =>
    request<{ peg_design: PegDesign }>("/api/checks/pegrna", postJson({ token, guide, extension, pam })),
  /**
   * Starts an analysis and resolves with its ID once it is saved. The server is asked to run it
   * in the background and is then polled, so a long plate does not hang on one request;
   * `onStage` hears each stage the server reports. A server that answers only when the
   * analysis is finished (no `status` in its reply) works too.
   */
  createAnalysis: async (form: FormData, onStage?: (stage: JobStage) => void, pollMs = 1000): Promise<{ id: string }> => {
    const started = await request<{ id: string; status?: JobStatus["status"] }>("/api/analyses", {
      method: "POST",
      body: form,
      headers: { Prefer: "respond-async" },
    });
    if (started.status !== "running") return { id: started.id };
    let dropped = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, pollMs));
      let job: JobStatus;
      try {
        job = await request<JobStatus>(`/api/analyses/${encodeURIComponent(started.id)}/status`);
        dropped = 0;
      } catch (err) {
        // A dropped connection is retried a few times; an answer from the server is final
        if (err instanceof ApiError && err.code !== "HTTP_ERROR") throw err;
        if (++dropped >= 5) throw err;
        continue;
      }
      if (job.status === "done") return { id: started.id };
      if (job.status === "failed") {
        throw new ApiError(job.error?.status ?? 500, job.error?.code ?? "INTERNAL", job.error?.message ?? "The analysis failed.");
      }
      if (job.stage) onStage?.(job.stage);
    }
  },
  getSequence: (id: string, sampleId: string, protein: string) =>
    request<SequenceContext>(
      `/api/analyses/${encodeURIComponent(id)}/sequence?sample=${encodeURIComponent(sampleId)}&protein=${encodeURIComponent(protein)}`
    ),
  writeAssessment: (id: string, sampleId: string) =>
    request<LlmAssessment>(`/api/analyses/${encodeURIComponent(id)}/samples/${encodeURIComponent(sampleId)}/assessment`, { method: "POST" }),
  getPrimers: (id: string) => request<{ primer_pairs: PrimerPair[]; template: PrimerTemplate }>(`/api/analyses/${encodeURIComponent(id)}/primers`),
  getStructures: (id: string, sampleId?: string) =>
    request<{ uniprot: string | null; structures: string[]; predicted: PredictedModel | null }>(
      `/api/analyses/${encodeURIComponent(id)}/structures${sampleId ? `?sample=${encodeURIComponent(sampleId)}` : ""}`
    ),
  suggestGenes: (q: string, species: string) =>
    request<{ suggestions: GeneSuggestion[] }>(`/api/genes/suggest?q=${encodeURIComponent(q)}&species=${encodeURIComponent(species)}`),
  checkTranscripts: (target: string, guide: string, species: string) =>
    request<TranscriptCoverageReply>(
      `/api/checks/transcripts?target=${encodeURIComponent(target)}&guide=${encodeURIComponent(guide)}&species=${encodeURIComponent(species)}`
    ),
  getLlmSettings: () => request<LlmSettingsView>("/api/llm/settings"),
  saveLlmSettings: (settings: {
    provider: "anthropic" | "openai_compatible";
    base_url: string;
    model: string;
    api_key?: string;
  }) =>
    request<LlmSettingsView>("/api/llm/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    }),
  getAlleleStructure: (id: string, sampleId: string) =>
    request<AlleleStructure>(`/api/analyses/${encodeURIComponent(id)}/structures/allele?sample=${encodeURIComponent(sampleId)}`),
};
