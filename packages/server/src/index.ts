import { buildApp, createDeps } from "./app.js";
import { loadConfig } from "./config.js";
import { setEngineConcurrency, setEngineQueueCap } from "./python.js";

const config = loadConfig();
const deps = createDeps(config);
const app = await buildApp(deps);
// Prune abandoned reference uploads on every server; it never deletes analyses.
const pruneRefs = () => deps.store.pruneReferences().catch((err) => console.error("prune refs failed:", err));
void pruneRefs();
setInterval(pruneRefs, 3600 * 1000).unref();
if (config.public) {
  setEngineConcurrency(Number(process.env.TRACEPULSE_MAX_ENGINE_RUNS ?? 2));
  setEngineQueueCap(Number(process.env.TRACEPULSE_MAX_ENGINE_QUEUE ?? 32));
  // Analyses on a public server are kept for retentionDays, then removed
  const sweep = () =>
    deps.store.sweep(config.retentionDays * 24 * 3600 * 1000).catch((err) => console.error("sweep failed:", err));
  void sweep();
  setInterval(sweep, 3600 * 1000).unref();
}
// HOST is for a container, where the published port only reaches 0.0.0.0.
await app.listen({ port: config.port, host: process.env.HOST ?? "127.0.0.1" });
console.log(`TracePulse API listening on http://127.0.0.1:${config.port} (data: ${config.dataDir}${config.offline ? ", offline" : ""}${config.public ? ", public" : ""})`);
