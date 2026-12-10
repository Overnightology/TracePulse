import { readFileSync } from "node:fs";
import path from "node:path";
import { buildApp, createDeps } from "./app.js";
import { loadConfig, REPO_ROOT } from "./config.js";
import { buildMultipart } from "./multipart.js";

const fixtures = path.join(REPO_ROOT, "tests/fixtures/elane/M1_knockout_exon2");
const app = await buildApp(createDeps(loadConfig({ offline: true })));
const { payload, headers } = buildMultipart(
  { name: "ELANE knockout example", guide: "CTGCGCGGAGGCCACTTCTG", mode: "KNOCKOUT", target: "ELANE", sample_source: "CLONE" },
  [
    { field: "reference", filename: "M1_01_WT_control.ab1", content: readFileSync(path.join(fixtures, "M1_01_WT_control.ab1")) },
    { field: "samples", filename: "M1_02_homozygous_del1.ab1", content: readFileSync(path.join(fixtures, "M1_02_homozygous_del1.ab1")) },
    { field: "samples", filename: "M1_04_compound_het_del1_ins1.ab1", content: readFileSync(path.join(fixtures, "M1_04_compound_het_del1_ins1.ab1")) },
  ]
);
const res = await app.inject({ method: "POST", url: "/api/analyses", payload, headers });
console.log(res.statusCode === 201 ? `Seeded ELANE example: ${res.json().id}` : `Seed failed: ${res.body}`);
await app.close();
