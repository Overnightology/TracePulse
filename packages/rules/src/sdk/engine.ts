/**
 * TracePulse rule engine - Decision Engine
 *
 * Implements a typed, deterministic, deterministic decision engine
 * that evaluates input states against registered rubrics and enforces
 * confidence-based hard gating.
 */

import {
  ConfidenceScorer,
  DecisionRule,
  GenericRubricSpec,
  RuleEvaluationContext,
} from "./types.js";

export interface EvaluatorEngineOptions {
  gateThreshold?: number;
}

export class DecisionEngine<
  TInput,
  TRubric extends GenericRubricSpec,
  TOutput extends { [K in keyof TRubric]: TRubric[K]["options"][number] }
> {
  private rubric: TRubric;
  private rules: Map<keyof TRubric, DecisionRule<TInput, any>> = new Map();
  private confidenceScorer?: ConfidenceScorer<TInput>;
  private gateThreshold: number;

  constructor(rubric: TRubric, options?: EvaluatorEngineOptions) {
    this.rubric = rubric;
    this.gateThreshold = options?.gateThreshold ?? 0.85;
  }

  /**
   * Returns the registered rubric specification.
   */
  public getRubric(): TRubric {
    return this.rubric;
  }

  /**
   * Sets or updates the gate confidence threshold (default: 0.85).
   */
  public setGateThreshold(threshold: number): this {
    if (threshold < 0 || threshold > 1) {
      throw new Error(`Gate threshold must be between 0.0 and 1.0, received ${threshold}`);
    }
    this.gateThreshold = threshold;
    return this;
  }

  /**
   * Gets the active gate threshold.
   */
  public getGateThreshold(): number {
    return this.gateThreshold;
  }

  /**
   * Registers a decision rule for a rubric dimension.
   */
  public registerRule<K extends keyof TRubric>(
    dimension: K,
    rule: DecisionRule<TInput, TRubric[K]["options"][number]>
  ): this {
    this.rules.set(dimension, rule);
    return this;
  }

  /**
   * Registers a confidence score evaluator.
   */
  public registerConfidenceScorer(scorer: ConfidenceScorer<TInput>): this {
    this.confidenceScorer = scorer;
    return this;
  }

  /**
   * Evaluates the input against the registered rubric rules.
   */
  public evaluate(input: TInput): {
    decisions: TOutput;
    confidence_score: number;
    gate_passed: boolean;
    reasons: string[];
    timestamp: string;
  } {
    const timestamp = new Date().toISOString();
    const decisions: Record<string, string> = {};
    const ctx: RuleEvaluationContext<TInput> = { input, timestamp, decisions };
    const reasons: string[] = [];

    // Evaluate each rubric dimension
    for (const key of Object.keys(this.rubric) as (keyof TRubric)[]) {
      const dimensionSpec = this.rubric[key];
      const rule = this.rules.get(key);

      if (!rule) {
        throw new Error(
          `No rule registered for rubric dimension '${String(key)}'. Register all dimensions before evaluating.`
        );
      }

      const { value, reason } = rule(ctx);

      // Validate option membership
      if (!dimensionSpec.options.includes(value)) {
        throw new Error(
          `Evaluated value '${String(value)}' is not a valid option for dimension '${String(
            key
          )}'. Expected one of: ${dimensionSpec.options.join(", ")}`
        );
      }

      decisions[key as string] = value;
      if (reason) {
        reasons.push(`[${String(key)}] ${reason}`);
      }
    }

    // Evaluate confidence score
    let confidence_score = 1.0;
    if (this.confidenceScorer) {
      confidence_score = Math.max(0.0, Math.min(1.0, this.confidenceScorer(ctx, decisions)));
    }

    const gate_passed = confidence_score >= this.gateThreshold;

    return {
      decisions: decisions as TOutput,
      confidence_score: Math.round(confidence_score * 10000) / 10000,
      gate_passed,
      reasons,
      timestamp,
    };
  }
}
