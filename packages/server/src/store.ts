import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AnalysisInput, AnalysisRecord, AnalysisSummary, StoredLlmSettings } from "./contract.js";

// Six hex digits on a private server; 32 (128 bits) on a public one, where an ID is the only key.
const ID_RE = /^[a-z0-9]+-(?:[a-f0-9]{6}|[a-f0-9]{32})$/;
const TOKEN_RE = /^[a-f0-9]{24}$/;
const TRACE_RE = /^traces\/[a-z0-9]+\.json$/;

export class FileStore {
  constructor(private readonly root: string) {}

  newId(unguessable = false): string {
    return `${Date.now().toString(36)}-${randomBytes(unguessable ? 16 : 3).toString("hex")}`;
  }

  async deleteAnalysis(id: string): Promise<void> {
    await fs.rm(this.analysisDir(id), { recursive: true, force: true });
  }

  /**
   * Remove analyses older than maxAgeMs and uploaded references older than a day.
   * Age is the analysis directory's modification time. Returns how many analyses went.
   */
  async sweep(maxAgeMs: number, now = Date.now()): Promise<number> {
    let removed = 0;
    const analyses = path.join(this.root, "analyses");
    for (const id of await fs.readdir(analyses).catch(() => [] as string[])) {
      if (!ID_RE.test(id)) continue;
      const stat = await fs.stat(path.join(analyses, id)).catch(() => null);
      if (stat && now - stat.mtimeMs > maxAgeMs) {
        await this.deleteAnalysis(id);
        removed++;
      }
    }
    await this.pruneReferences(now);
    return removed;
  }

  /** Remove uploaded references in tmp/ older than a day. Safe on any server; it never touches analyses. */
  async pruneReferences(now = Date.now()): Promise<void> {
    const tmp = path.join(this.root, "tmp");
    for (const name of await fs.readdir(tmp).catch(() => [] as string[])) {
      const file = path.join(tmp, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && now - stat.mtimeMs > 24 * 3600 * 1000) await fs.rm(file, { force: true });
    }
  }

  analysisDir(id: string): string {
    if (!ID_RE.test(id)) throw new Error("Invalid analysis id");
    return path.join(this.root, "analyses", id);
  }

  async createAnalysisDir(id: string): Promise<string> {
    const dir = this.analysisDir(id);
    await fs.mkdir(path.join(dir, "uploads"), { recursive: true });
    return dir;
  }

  private settingsPath(): string {
    return path.join(this.root, "llm-settings.json");
  }

  /**
   * Model settings, including the API key. The file sits in the data directory, which is
   * not tracked by git, and is written so that only the user who runs the server can
   * read it. The key is never returned to the browser, only whether one is stored.
   */
  async saveLlmSettings(settings: StoredLlmSettings): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(this.settingsPath(), JSON.stringify(settings, null, 2), { mode: 0o600 });
    await fs.chmod(this.settingsPath(), 0o600).catch(() => undefined);
  }

  async getLlmSettings(): Promise<StoredLlmSettings | null> {
    try {
      return JSON.parse(await fs.readFile(this.settingsPath(), "utf-8")) as StoredLlmSettings;
    } catch {
      return null;
    }
  }

  async clearLlmSettings(): Promise<void> {
    await fs.rm(this.settingsPath(), { force: true });
  }

  async saveRecord(record: AnalysisRecord): Promise<void> {
    await fs.writeFile(path.join(this.analysisDir(record.id), "record.json"), JSON.stringify(record));
  }

  async getRecord(id: string): Promise<AnalysisRecord | null> {
    if (!ID_RE.test(id)) return null;
    try {
      return JSON.parse(await fs.readFile(path.join(this.analysisDir(id), "record.json"), "utf-8"));
    } catch {
      return null;
    }
  }

  async list(): Promise<AnalysisSummary[]> {
    const dir = path.join(this.root, "analyses");
    const ids = await fs.readdir(dir).catch(() => [] as string[]);
    const records = await Promise.all(ids.map((id) => this.getRecord(id)));
    return records
      .filter((r): r is AnalysisRecord => r !== null)
      .map((r) => ({
        id: r.id,
        name: r.name,
        created_at: r.created_at,
        mode: r.mode,
        sample_count: r.samples.length,
        failed_count: r.samples.filter((s) => s.error !== null).length,
        gene_symbol: r.target?.gene_symbol ?? null,
      }))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  /** Path of the reference read an analysis was run with, from its engine request. */
  async referencePathFor(id: string): Promise<string | null> {
    try {
      const request = JSON.parse(await fs.readFile(path.join(this.analysisDir(id), "request.json"), "utf-8"));
      return typeof request.reference_path === "string" ? request.reference_path : null;
    } catch {
      return null;
    }
  }

  /**
   * The .ab1 files an analysis was run with, from its engine request. Names are the stored
   * file names; the names they were uploaded under come from the record.
   */
  async inputsFor(record: AnalysisRecord): Promise<AnalysisInput[]> {
    let request: { reference_path?: string; reverse_reference_path?: string | null; samples?: { path: string; file_name: string }[] };
    try {
      request = JSON.parse(await fs.readFile(path.join(this.analysisDir(record.id), "request.json"), "utf-8"));
    } catch {
      return [];
    }
    const inputs: AnalysisInput[] = [];
    if (request.reference_path) {
      inputs.push({ role: "reference", file_name: record.core.reference.file_name, name: path.basename(request.reference_path) });
    }
    if (request.reverse_reference_path) {
      inputs.push({
        role: "reference_reverse",
        file_name: record.core.reverse_reference?.file_name ?? path.basename(request.reverse_reference_path),
        name: path.basename(request.reverse_reference_path),
      });
    }
    for (const s of request.samples ?? []) inputs.push({ role: "sample", file_name: s.file_name, name: path.basename(s.path) });
    return inputs;
  }

  /** One uploaded .ab1 file of an analysis, by a name inputsFor listed. */
  async readInput(record: AnalysisRecord, name: string): Promise<Buffer | null> {
    const inputs = await this.inputsFor(record);
    if (!inputs.some((i) => i.name === name)) return null;
    return fs.readFile(path.join(this.analysisDir(record.id), "uploads", name)).catch(() => null);
  }

  async readTrace(id: string, name: string): Promise<string | null> {
    if (!ID_RE.test(id) || !TRACE_RE.test(name)) return null;
    return fs.readFile(path.join(this.analysisDir(id), name), "utf-8").catch(() => null);
  }

  async saveReferenceUpload(content: Buffer): Promise<string> {
    const token = randomBytes(12).toString("hex");
    await fs.mkdir(path.join(this.root, "tmp"), { recursive: true });
    await fs.writeFile(this.referencePath(token), content);
    return token;
  }

  referencePath(token: string): string {
    if (!TOKEN_RE.test(token)) throw new Error("Invalid token");
    return path.join(this.root, "tmp", `${token}.ab1`);
  }

  async hasReference(token: string): Promise<boolean> {
    if (!TOKEN_RE.test(token)) return false;
    return fs.access(this.referencePath(token)).then(() => true, () => false);
  }
}
