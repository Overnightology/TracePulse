#!/usr/bin/env node
/**
 * CLI Runner for the rule engine's Sanger QC triage and gate
 *
 * Reads TraceMetricState JSON from a file or standard input,
 * evaluates it against SangerQcRubric, and outputs the resulting decision payload JSON.
 *
 * Usage:
 *   tracepulse-rules [options] [input.json]
 *   cat metrics.json | tracepulse-rules [options]
 */

import * as fs from "node:fs";
import * as process from "node:process";
import { evaluateTraceMetrics, SangerQcDecision, TraceMetricState } from "./index.js";

interface CliArgs {
  filePath?: string;
  gateThreshold?: number;
  pretty: boolean;
  failOnGate: boolean;
  summary: boolean;
  help: boolean;
}

function parseArgs(args: string[]): CliArgs {
  const result: CliArgs = {
    pretty: true,
    failOnGate: false,
    summary: false,
    help: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      result.help = true;
    } else if (arg === "--pretty") {
      result.pretty = true;
    } else if (arg === "--compact") {
      result.pretty = false;
    } else if (arg === "--fail-on-gate") {
      result.failOnGate = true;
    } else if (arg === "--summary") {
      result.summary = true;
    } else if (arg === "--threshold" || arg === "-t") {
      const next = args[++i];
      if (!next || isNaN(parseFloat(next))) {
        console.error("Error: --threshold requires a float value between 0.0 and 1.0");
        process.exit(1);
      }
      result.gateThreshold = parseFloat(next);
    } else if (!arg.startsWith("-")) {
      result.filePath = arg;
    }
  }

  return result;
}

function printUsage(): void {
  console.log(`
TracePulse rules - Sanger QC triage

Usage:
  tracepulse-rules [options] [path/to/trace_metrics.json]
  cat trace_metrics.json | tracepulse-rules [options]

Options:
  -t, --threshold <float>   Override hard gate confidence threshold (default: 0.85)
  --compact                 Print minified single-line JSON output
  --fail-on-gate            Exit with code 1 if hard gate fails (passes_gate is false)
  --summary                 Print human-readable ANSI triage summary instead of raw JSON
  -h, --help                Show this help message

Exit Codes:
  0: Evaluation succeeded and gate passed (or --fail-on-gate not set)
  1: Hard gate rejected trace (when --fail-on-gate is enabled) or invalid input
  2: System/file error
`);
}

async function readInput(filePath?: string): Promise<string> {
  if (filePath && filePath !== "-") {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Input file not found: ${filePath}`);
    }
    return fs.readFileSync(filePath, "utf-8");
  }

  // Read from standard input
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf-8");

    if (process.stdin.isTTY) {
      reject(new Error("No input file provided and standard input is empty. Use --help for usage."));
      return;
    }

    process.stdin.on("data", (chunk) => {
      data += chunk;
    });

    process.stdin.on("end", () => {
      resolve(data);
    });

    process.stdin.on("error", (err) => {
      reject(err);
    });
  });
}

function formatSummary(d: SangerQcDecision): string {
  const gateSymbol = d.passes_gate ? "✓ PASSED (P >= 0.85)" : "✗ REJECTED (P < 0.85)";
  const lines = [
    "===========================================================",
    ` TracePulse Sanger Triage Decision: ${d.sample_id}`,
    "===========================================================",
    ` QC Status:          ${d.qc_status}`,
    ` Failure Mode:       ${d.failure_mode}`,
    ` Genotype:           ${d.genotype_classification}`,
    ` Clone Action:       ${d.clone_action}`,
    ` Quality Confidence: ${(d.confidence_score * 100).toFixed(2)}%`,
    ` Assessment:        ${gateSymbol}`,
    "-----------------------------------------------------------",
    " Reasoning Breakdown:",
    ...d.reasons.map((r) => `  * ${r}`),
    "-----------------------------------------------------------",
    " Metrics Summary:",
    `  Mean Phred: ${d.metrics_summary.mean_phred_score.toFixed(1)} | Min Phred (window): ${d.metrics_summary.min_phred_in_window.toFixed(1)}`,
    `  SNR: ${d.metrics_summary.signal_to_noise_ratio.toFixed(1)} | Spacing StDev: ${d.metrics_summary.peak_spacing_stdev.toFixed(2)}`,
    `  Secondary Peak Ratio: ${(d.metrics_summary.uncalled_secondary_peaks_ratio * 100).toFixed(1)}% | Deconv R²: ${(d.metrics_summary.deconvolution_r_squared !== null ? d.metrics_summary.deconvolution_r_squared.toFixed(2) : "n/a")}`,
    `  Allele Decomp: WT ${(d.metrics_summary.wt_efficiency * 100).toFixed(1)}% | Frameshift ${(d.metrics_summary.frameshift_efficiency * 100).toFixed(1)}% | In-frame ${(d.metrics_summary.in_frame_efficiency * 100).toFixed(1)}%`,
    "===========================================================",
  ];
  return lines.join("\n");
}

export async function runCli(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printUsage();
    process.exit(0);
  }

  let rawContent: string;
  try {
    rawContent = await readInput(args.filePath);
  } catch (err: any) {
    console.error(`Error reading input: ${err.message}`);
    process.exit(2);
  }

  let metricState: TraceMetricState;
  try {
    metricState = JSON.parse(rawContent);
  } catch (err: any) {
    console.error(`Error parsing JSON input: ${err.message}`);
    process.exit(1);
  }

  if (!metricState.sample_id) {
    console.error("Error: Input JSON missing required property 'sample_id'");
    process.exit(1);
  }

  const decision = evaluateTraceMetrics(metricState, {
    gateThreshold: args.gateThreshold,
  });

  if (args.summary) {
    console.log(formatSummary(decision));
  } else {
    console.log(JSON.stringify(decision, null, args.pretty ? 2 : undefined));
  }

  if (args.failOnGate && !decision.passes_gate) {
    process.exit(1);
  }
}

// Execute if run directly
if (process.argv[1] && (process.argv[1].endsWith("cli.js") || process.argv[1].endsWith("cli.ts") || process.argv[1].endsWith("tracepulse-rules"))) {
  runCli().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(2);
  });
}
