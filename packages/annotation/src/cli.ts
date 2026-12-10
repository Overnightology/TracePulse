#!/usr/bin/env node
/**
 * CLI interface for annotation pipeline.
 *
 * Usage:
 *   npx tsx src/cli.ts --sample path/to/sample.json --transcript ENST00000263621 --uniprot P08246 \
 *     --guide CTGCGCGGAGGCCACTTCTG [--gene ELANE] [--md] [--out report.md]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { SangerQcEvaluator } from "@tracepulse/rules";
import { ReasoningEngine } from "./pipeline.js";
import { AnnotationInput, TraceMetricState } from "./types.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let samplePath: string | null = null;
  let gene: string | undefined = undefined;
  let transcript: string | undefined = undefined;
  let uniprot: string | undefined = undefined;
  let cutSite: number | undefined = undefined;
  let guide: string | undefined = undefined;
  let outputMarkdown = false;
  let outFile: string | null = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sample" && args[i + 1]) {
      samplePath = args[++i];
    } else if (args[i] === "--gene" && args[i + 1]) {
      gene = args[++i];
    } else if (args[i] === "--transcript" && args[i + 1]) {
      transcript = args[++i];
    } else if (args[i] === "--uniprot" && args[i + 1]) {
      uniprot = args[++i];
    } else if (args[i] === "--cut-site" && args[i + 1]) {
      cutSite = parseInt(args[++i], 10);
    } else if (args[i] === "--guide" && args[i + 1]) {
      guide = args[++i];
    } else if (args[i] === "--md" || args[i] === "--markdown") {
      outputMarkdown = true;
    } else if (args[i] === "--out" && args[i + 1]) {
      outFile = args[++i];
    }
  }

  if (!samplePath || !transcript || !uniprot || (cutSite === undefined && !guide)) {
    console.error("Usage: tracepulse-annotate --sample <path.json> --transcript <id> --uniprot <id> [--cut-site <int> | --guide <seq>] [--gene <name>] [--md] [--out <file>]");
    process.exit(1);
  }

  const raw = fs.readFileSync(path.resolve(process.cwd(), samplePath), "utf-8");
  const parsed = JSON.parse(raw);

  const metricState: TraceMetricState = parsed.metric_state ?? parsed;
  const evaluator = new SangerQcEvaluator();
  const qcDecision = parsed.qc_decision ?? evaluator.evaluate(metricState);

  const payload: AnnotationInput = {
    metric_state: metricState,
    qc_decision: qcDecision,
    gene_symbol: gene,
    transcript_id: transcript,
    uniprot_accession: uniprot,
    cut_site_cdna: cutSite,
    guide_rna: guide,
  };

  const engine = new ReasoningEngine();
  const result = await engine.evaluateTrace(payload);

  let outputStr: string;
  if (outputMarkdown) {
    if (result.gated) {
      outputStr = `# Read rejected by the quality gate\n\n**Reason**: ${result.reason}\n**Action**: ${result.recommendation}\n`;
    } else {
      outputStr = result.markdown_report;
    }
  } else {
    outputStr = JSON.stringify(result, null, 2);
  }

  if (outFile) {
    fs.writeFileSync(path.resolve(process.cwd(), outFile), outputStr, "utf-8");
    console.log(`Report written to ${outFile}`);
  } else {
    console.log(outputStr);
  }
}

main().catch((err) => {
  console.error("Reasoning Engine error:", err);
  process.exit(1);
});
