export type RunStatus = "running" | "completed" | "failed" | "budget_exceeded" | "dead_lettered";
export type StepStatus = "pending" | "running" | "completed" | "failed";

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier?: number;
}

export interface BudgetPolicy {
  maxCostUsd: number;
  maxTotalTokens: number;
  maxStepAttempts: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface StepExecutionResult<TOutput = unknown> {
  output: TOutput;
  usage?: TokenUsage;
}

export interface StepContext<TInput = unknown> {
  runId: string;
  workflowName: string;
  traceId: string;
  stepId: string;
  attempt: number;
  input: TInput;
  upstream: Record<string, unknown>;
}

export interface AgentStepDefinition<TInput = any, TOutput = any> {
  id: string;
  name: string;
  providerKey?: string;
  dependsOn?: string[];
  retryPolicy?: RetryPolicy;
  handler: (ctx: StepContext<TInput>) => Promise<StepExecutionResult<TOutput>>;
}

export interface WorkflowDefinition<TInput = any> {
  name: string;
  maxConcurrency?: number;
  budgetPolicy: BudgetPolicy;
  steps: Array<AgentStepDefinition<TInput, unknown>>;
}

export type RuntimeErrorCode =
  | "DAG_CYCLE_DETECTED"
  | "DAG_UNKNOWN_DEPENDENCY"
  | "DAG_DUPLICATE_STEP"
  | "RUN_NOT_FOUND"
  | "BUDGET_EXCEEDED"
  | "CIRCUIT_OPEN"
  | "STEP_EXECUTION_FAILED";

export class RuntimeError extends Error {
  constructor(
    public readonly code: RuntimeErrorCode,
    message: string,
    public readonly retryable = false
  ) {
    super(message);
    this.name = "RuntimeError";
  }
}

export interface TraceSpanRecord {
  span_id: string;
  trace_id: string;
  parent_span_id: string | null;
  run_id: string;
  step_id: string | null;
  name: string;
  status: "ok" | "error";
  started_at: string;
  ended_at: string;
  duration_ms: number;
  attributes_json: string;
}
