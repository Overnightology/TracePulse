// Copies the simulated ELANE panel into the web UI as six loadable examples.
// Source: tests/fixtures/elane (written by engine-dsp/tracepulse_dsp/elane_panel.py; regenerate it there first).
// Run: npm run examples
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PANEL = path.join(ROOT, "tests/fixtures/elane");
const OUT = path.join(ROOT, "packages/web-ui/public/examples");
const TARGET = "ENST00000263621";

// What the form needs that the manifest does not say
const MODULES = {
  M1_knockout_exon2: { title: "Knockout · single guide", summary: "Cas9 RNP at ELANE exon 2: clones, a pool, paired reverse reads and one failed read.", mode: "KNOCKOUT", sample_source: "CLONE", name: "Example: knockout, ELANE exon 2" },
  M2_excision_promoter: { title: "Knockout · paired-guide excision", summary: "Two Cas9 guides removing 42 bp of the ELANE promoter.", mode: "KNOCKOUT", sample_source: "CLONE", name: "Example: promoter excision, ELANE" },
  M3_cbe_exon4_stop: { title: "Base editing · CBE stop codon", summary: "BE4max writing CAG>TAG at Gln134, a pool series from 10 to 100%.", mode: "BASE_EDITING", sample_source: "POOL", editor: "CBE", window_start: 4, window_end: 8, name: "Example: CBE, ELANE exon 4" },
  M4_abe_tata_box: { title: "Base editing · ABE promoter", summary: "ABE8e converting the adenines of the ELANE TATA box.", mode: "BASE_EDITING", sample_source: "POOL", editor: "ABE", window_start: 4, window_end: 9, name: "Example: ABE, ELANE TATA box" },
  M5_hdr_G214R: { title: "HDR knock-in · p.Gly214Arg", summary: "Cas9 with a 100 nt ssODN installing c.640G>A.", mode: "HDR", sample_source: "CLONE", name: "Example: HDR, ELANE p.Gly214Arg" },
  M6_prime_G214R: { title: "Prime editing · p.Gly214Arg", summary: "PE3 writing the same c.640G>A substitution.", mode: "PRIME_EDITING", sample_source: "POOL", name: "Example: prime editing, ELANE p.Gly214Arg" },
};

// The panel's reverse reads do not share a name with their forward reads; the app pairs clone1_F with clone1_R
const RENAME = {
  "M1_09_WT_control_reverse.ab1": "M1_01_WT_control_R.ab1",
  "M1_10_homozygous_del1_reverse.ab1": "M1_02_homozygous_del1_R.ab1",
};

const MODE_WORDS = { KNOCKOUT: "Knockout", BASE_EDITING: "Base editing", HDR: "HDR", PRIME_EDITING: "Prime editing" };

const manifest = JSON.parse(readFileSync(path.join(PANEL, "manifest.json"), "utf8"));
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const index = manifest.modules.map((m) => {
  const extra = MODULES[m.key];
  if (!extra) throw new Error(`No example settings for ${m.key}`);
  mkdirSync(path.join(OUT, m.key));
  const copy = (sample) => {
    const from = path.basename(sample.file);
    const to = RENAME[from] ?? from;
    copyFileSync(path.join(PANEL, sample.file), path.join(OUT, m.key, to));
    return `${m.key}/${to}`;
  };
  const isRef = (s) => /_WT_control$/.test(s.sample_id);
  const isRevRef = (s) => /_WT_control_reverse$/.test(s.sample_id);
  const refSample = m.samples.find(isRef);
  if (!refSample) throw new Error(`${m.key} has no WT control`);
  const revRef = m.samples.find(isRevRef);
  const entry = {
    key: m.key,
    ...extra,
    guide: m.guides[0].protospacer_5_to_3,
    ...(m.key === "M2_excision_promoter" ? { guide2: m.guides[1].protospacer_5_to_3 } : {}),
    ...(extra.mode === "HDR" ? { donor: m.reagents["ssODN sense 5'-3'"] } : {}),
    ...(extra.mode === "PRIME_EDITING" ? { pegrna_extension: m.reagents["pegRNA 3' extension 5'-3'"] } : {}),
    target: TARGET,
    species: "homo_sapiens",
    reference: copy(refSample),
    ...(revRef ? { reference_reverse: copy(revRef) } : {}),
    samples: m.samples.filter((s) => !isRef(s) && !isRevRef(s)).map(copy),
    zip: `${m.key}.zip`,
  };
  for (const [k, v] of Object.entries(entry)) if (v === undefined) throw new Error(`${m.key}: ${k} is missing`);

  const lines = [
    `TracePulse example: ${entry.title}`,
    "",
    "These are simulated reads with a known allele composition, generated for testing.",
    "They are not experimental data.",
    "",
    m.intent,
    "",
    "Enter these settings on the New analysis page:",
    `  Reference:          ${path.basename(entry.reference)}`,
    ...(entry.reference_reverse ? [`  Reverse reference:  ${path.basename(entry.reference_reverse)}`] : []),
    `  Edited samples:     every other .ab1 file in this folder`,
    `  Clone or pool:      ${entry.sample_source === "CLONE" ? "Single-cell derived clone" : "Pool of edited cells"}`,
    `  sgRNA:              ${entry.guide}`,
    ...(entry.guide2 ? [`  Second sgRNA:       ${entry.guide2}`] : []),
    `  Editing type:       ${MODE_WORDS[entry.mode]}`,
    ...(entry.editor ? [`  Editor:             ${entry.editor}`, `  Window:             ${entry.window_start} to ${entry.window_end}`] : []),
    ...(entry.donor ? [`  Donor ssODN:        ${entry.donor}`] : []),
    ...(entry.pegrna_extension ? [`  pegRNA extension:   ${entry.pegrna_extension}`] : []),
    `  Species:            Human`,
    `  Gene or transcript: ${entry.target}`,
    "",
  ];
  writeFileSync(path.join(OUT, m.key, "README.txt"), lines.join("\n"));
  execFileSync("zip", ["-q", "-X", "-r", `${m.key}.zip`, m.key], { cwd: OUT });
  return entry;
});

writeFileSync(path.join(OUT, "examples.json"), JSON.stringify(index, null, 2) + "\n");
console.log(`Wrote ${index.length} examples to ${path.relative(ROOT, OUT)}`);
