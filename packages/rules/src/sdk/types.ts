/**
 * TracePulse rule engine - Core Types & Declarations
 *
 * Provides typed definitions for rubric-driven decision engines,
 * scoring functions, and deterministic evaluation gates.
 */

export interface RubricChoiceItem<TOptions extends readonly string[]> {
  readonly type: "choice";
  readonly options: TOptions;
  readonly question: string;
}

export type GenericRubricSpec = Record<string, RubricChoiceItem<readonly string[]>>;

export interface DecisionEvaluationResult<TOutput extends Record<string, string>> {
  decisions: TOutput;
  confidence_score: number;
  gate_passed: boolean;
  reasons: string[];
}

export interface RuleEvaluationContext<TInput> {
  input: TInput;
  timestamp: string;
  decisions: Record<string, string>;
}

export type DecisionRule<TInput, TValue> = (
  ctx: RuleEvaluationContext<TInput>
) => { value: TValue; reason?: string };

export type ConfidenceScorer<TInput> = (
  ctx: RuleEvaluationContext<TInput>,
  decisions: Record<string, string>
) => number;
