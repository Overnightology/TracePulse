/**
 * Downloads DepMap Public 24Q4 from figshare and writes the compact files DepMapData reads.
 *
 *   npm --prefix packages/server run depmap:sync
 *   npm --prefix packages/server run depmap:sync -- --skip-gene-effect   (keep the existing table)
 *
 * About 470 MB is downloaded once (the gene-effect table is streamed, not stored); about
 * 60 MB is kept in <dataDir>/depmap. DepMap data is CC BY 4.0: cite the DepMap release.
 */

import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { loadConfig } from "./config.js";
import { DEPMAP_FILES, DEPMAP_RELEASE, EFFECT_MISSING, summariseProfile, type CnSegment, type DepMapModel } from "./depmap.js";

const url = (id: number) => `https://ndownloader.figshare.com/files/${id}`;

/** RFC 4180 CSV: quoted fields may hold commas, quotes and newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** "A1BG (1)" -> "A1BG" */
export const geneSymbol = (header: string) => header.replace(/\s*\(\d+\)\s*$/, "").trim().toUpperCase();

async function download(id: number): Promise<Response> {
  const resp = await fetch(url(id));
  if (!resp.ok || !resp.body) throw new Error(`Download of figshare file ${id} failed with HTTP ${resp.status}`);
  return resp;
}

async function csvRows(id: number): Promise<Record<string, string>[]> {
  const [header, ...rows] = parseCsv(await (await download(id)).text()).filter((r) => r.length > 1);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

async function syncGeneEffect(dir: string, log: (msg: string) => void): Promise<{ genes: string[]; effectModels: string[] }> {
  log("gene effect (429 MB, streamed)");
  const effLines = createInterface({ input: Readable.fromWeb((await download(DEPMAP_FILES.geneEffect)).body as never) });
  let genes: string[] = [];
  const effectModels: string[] = [];
  const rows: Int16Array[] = [];
  for await (const line of effLines) {
    const f = line.split(",");
    if (genes.length === 0) { genes = f.slice(1).map(geneSymbol); continue; }
    effectModels.push(f[0]);
    const row = new Int16Array(genes.length);
    for (let g = 0; g < genes.length; g++) {
      const v = f[g + 1];
      row[g] = v === "" || v === "NA" ? EFFECT_MISSING : Math.max(-32767, Math.min(32767, Math.round(Number(v) * 1000)));
    }
    rows.push(row);
    if (rows.length % 200 === 0) log(`  ${rows.length} cell lines`);
  }
  // Gene-major, so one gene's effect across all lines is contiguous
  const matrix = new Int16Array(genes.length * rows.length);
  for (let m = 0; m < rows.length; m++) for (let g = 0; g < genes.length; g++) matrix[g * rows.length + m] = rows[m][g];
  await fs.writeFile(path.join(dir, "gene_effect.bin"), Buffer.from(matrix.buffer));
  await fs.writeFile(path.join(dir, "effect_genes.json"), JSON.stringify(genes));
  await fs.writeFile(path.join(dir, "effect_models.json"), JSON.stringify(effectModels));

  return { genes, effectModels };
}

async function main() {
  const dir = path.join(loadConfig().dataDir, "depmap");
  await fs.mkdir(dir, { recursive: true });
  const write = (name: string, data: unknown) => fs.writeFile(path.join(dir, name), JSON.stringify(data));
  const log = (msg: string) => console.log(`[depmap] ${msg}`);

  log("cell lines");
  const models: DepMapModel[] = (await csvRows(DEPMAP_FILES.models)).map((r) => ({
    model_id: r.ModelID,
    name: r.CellLineName,
    rrid: r.RRID || null,
  }));
  await write("models.json", models);

  log("copy number (34 MB)");
  // Every WGS/WES profile of a line, ranked so DepMap's default DNA profile wins; some lines
  // have absolute copy number only for a non-default profile
  const profileModel = new Map<string, string>();
  const rank = new Map<string, number>();
  for (const r of await csvRows(DEPMAP_FILES.allProfiles)) {
    if (r.Datatype === "wgs" || r.Datatype === "wes") { profileModel.set(r.ProfileID, r.ModelID); rank.set(r.ProfileID, r.Datatype === "wgs" ? 1 : 2); }
  }
  for (const r of await csvRows(DEPMAP_FILES.profiles)) if (r.ProfileType === "dna") { profileModel.set(r.ProfileID, r.ModelID); rank.set(r.ProfileID, 0); }
  const byProfile: Record<string, CnSegment[]> = {};
  const cnLines = createInterface({ input: Readable.fromWeb((await download(DEPMAP_FILES.copyNumber)).body as never) });
  let cnHeader: string[] | null = null;
  for await (const line of cnLines) {
    const f = line.split(",");
    if (!cnHeader) { cnHeader = f; continue; }
    if (!profileModel.has(f[0])) continue;
    const minor = f[5] === "" ? null : Number(f[5]);
    (byProfile[f[0]] ??= []).push([f[1], Number(f[2]), Number(f[3]), Number(f[4]), minor, f[6] === "LOH"]);
  }
  const best = new Map<string, string>(); // model -> best-ranked profile with data
  for (const profile of Object.keys(byProfile)) {
    const model = profileModel.get(profile)!;
    const current = best.get(model);
    if (current === undefined || rank.get(profile)! < rank.get(current)!) best.set(model, profile);
  }
  const cn: Record<string, CnSegment[]> = {};
  const summary: Record<string, ReturnType<typeof summariseProfile>> = {};
  for (const [model, profile] of best) {
    cn[model] = byProfile[profile];
    summary[model] = summariseProfile(byProfile[profile]);
  }
  await write("copy_number.json", cn);
  await write("copy_number_summary.json", summary);

  log("common essential genes");
  const essentials = parseCsv(await (await download(DEPMAP_FILES.commonEssentials)).text()).slice(1).map((r) => geneSymbol(r[0])).filter(Boolean);
  await write("common_essentials.json", essentials);

  const skipEffect = process.argv.includes("--skip-gene-effect") && existsSync(path.join(dir, "effect_models.json"));
  let genes: string[];
  let effectModels: string[];
  if (skipEffect) {
    log("gene effect: keeping the existing table");
    genes = JSON.parse(await fs.readFile(path.join(dir, "effect_genes.json"), "utf-8"));
    effectModels = JSON.parse(await fs.readFile(path.join(dir, "effect_models.json"), "utf-8"));
  } else {
    ({ genes, effectModels } = await syncGeneEffect(dir, log));
  }

  await write("manifest.json", {
    release: DEPMAP_RELEASE,
    license: "CC BY 4.0",
    source: "https://doi.org/10.25452/figshare.plus.27993248.v1",
    created_at: new Date().toISOString(),
    counts: { models: models.length, copy_number_models: Object.keys(cn).length, essentials: essentials.length, genes: genes.length, effect_models: effectModels.length },
  });
  log(`done: ${dir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
