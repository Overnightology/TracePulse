/**
 * Analyses that run after their request has been answered.
 *
 * A plate can take minutes, longer than a proxy keeps a request open, so the browser asks for
 * the analysis to run in the background (`Prefer: respond-async`), gets its ID at once and then
 * asks for its status until it is done. The status names the stage the server is really in.
 *
 * The jobs are held in memory: a job that was running when the server stopped is gone, and
 * its status then reads as not found.
 */

import type { JobStage, JobStatus } from "./contract.js";

/** How long a finished or failed job can still be asked about. */
const KEEP_MS = 3600 * 1000;

interface Job extends JobStatus {
  /** When the job finished or failed; null while it runs. */
  endedAt: number | null;
}

export class JobRegistry {
  private readonly jobs = new Map<string, Job>();

  start(id: string): void {
    this.prune();
    this.jobs.set(id, { status: "running", stage: "engine", endedAt: null });
  }

  stage(id: string, stage: JobStage): void {
    const job = this.jobs.get(id);
    if (job && job.status === "running") job.stage = stage;
  }

  finish(id: string, now = Date.now()): void {
    const job = this.jobs.get(id);
    if (job) Object.assign(job, { status: "done", stage: null, endedAt: now });
  }

  fail(id: string, error: NonNullable<JobStatus["error"]>, now = Date.now()): void {
    const job = this.jobs.get(id);
    if (job) Object.assign(job, { status: "failed", stage: null, error, endedAt: now });
  }

  get(id: string): JobStatus | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    const { endedAt: _endedAt, ...status } = job;
    void _endedAt;
    return status;
  }

  /** Forget jobs that ended more than an hour ago. */
  prune(now = Date.now()): void {
    for (const [id, job] of this.jobs) {
      if (job.endedAt !== null && now - job.endedAt > KEEP_MS) this.jobs.delete(id);
    }
  }
}
