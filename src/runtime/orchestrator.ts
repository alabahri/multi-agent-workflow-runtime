import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  RuntimeError,
  type AgentStepDefinition,
  type RetryPolicy,
  type WorkflowDefinition,
} from "../core/types.js";
import { BudgetEnforcer } from "../guardrails/budgetEnforcer.js";
import { CircuitBreakerRegistry } from "../guardrails/circuitBreaker.js";
import { computeBackoffMs, isRetryableError, sleepMs } from "../guardrails/retry.js";
import { RuntimeMetrics } from "../observability/metrics.js";
import { generateSpanId, generateW3cTraceId, RuntimeTracer } from "../observability/tracer.js";
import type { CheckpointStore } from "../storage/checkpointStore.js";
import { getReadySteps, validateDag } from "./dagScheduler.js";

const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 2,
  baseDelayMs: 5,
  maxDelayMs: 200,
  backoffMultiplier: 2,
};

export interface OrchestratorRunOutcome {
  runId: string;
  traceId: string;
  status: "completed" | "failed" | "budget_exceeded" | "dead_lettered";
  outputs: Record<string, unknown>;
  budget: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    totalStepAttempts: number;
  };
  error?: {
    code: string;
    message: string;
    failedStepId?: string;
  };
}

export class DurableAgentOrchestrator {
  public readonly tracer: RuntimeTracer;
  public readonly metrics: RuntimeMetrics;
  public readonly circuitBreakers: CircuitBreakerRegistry;

  constructor(
    private readonly store: CheckpointStore,
    options: {
      circuitBreakers?: CircuitBreakerRegistry;
      metrics?: RuntimeMetrics;
    } = {}
  ) {
    this.tracer = new RuntimeTracer(store);
    this.metrics = options.metrics ?? new RuntimeMetrics();
    this.circuitBreakers = options.circuitBreakers ?? new CircuitBreakerRegistry(3, 30_000);
  }

  async startRun<TInput>(
    workflow: WorkflowDefinition<TInput>,
    input: TInput,
    runId = `run_${crypto.randomUUID()}`
  ): Promise<OrchestratorRunOutcome> {
    validateDag(workflow);
    const traceId = generateW3cTraceId();
    this.store.createRun(
      runId,
      workflow.name,
      input,
      traceId,
      workflow.steps.map((s) => s.id)
    );

    const budget = new BudgetEnforcer(workflow.budgetPolicy);
    return this.executeLoop(workflow, runId, traceId, input, new Map(), budget);
  }

  async resumeRun<TInput>(
    workflow: WorkflowDefinition<TInput>,
    runId: string
  ): Promise<OrchestratorRunOutcome> {
    validateDag(workflow);
    const run = this.store.getRun(runId);
    if (!run) {
      throw new RuntimeError("RUN_NOT_FOUND", `Run '${runId}' not found.`);
    }

    const input = JSON.parse(run.input_json) as TInput;
    const checkpoints = this.store.getStepCheckpoints(runId);
    const completedOutputs = new Map<string, unknown>();

    for (const cp of checkpoints) {
      if (cp.status === "completed") {
        completedOutputs.set(cp.step_id, cp.output_json ? JSON.parse(cp.output_json) : null);
      }
    }

    this.store.markRunResuming(runId);
    const budget = new BudgetEnforcer(workflow.budgetPolicy, {
      inputTokens: run.total_input_tokens,
      outputTokens: run.total_output_tokens,
      costUsd: run.total_cost_usd,
    });

    return this.executeLoop(workflow, runId, run.trace_id, input, completedOutputs, budget);
  }

  private async executeLoop<TInput>(
    workflow: WorkflowDefinition<TInput>,
    runId: string,
    traceId: string,
    input: TInput,
    completedOutputs: Map<string, unknown>,
    budget: BudgetEnforcer
  ): Promise<OrchestratorRunOutcome> {
    const rootSpanId = generateSpanId();
    const runStartMs = performance.now();
    const runStartWall = Date.now();

    const completedIds = new Set<string>(completedOutputs.keys());
    const failedIds = new Set<string>();
    const inFlightIds = new Set<string>();

    let terminalError: { code: string; message: string; failedStepId?: string } | undefined;

    while (completedIds.size < workflow.steps.length && !terminalError) {
      const ready = getReadySteps(workflow, completedIds, inFlightIds, failedIds);
      if (ready.length === 0) break;

      await Promise.all(
        ready.map(async (step) => {
          inFlightIds.add(step.id);
          try {
            const upstream: Record<string, unknown> = {};
            for (const dep of step.dependsOn ?? []) {
              upstream[dep] = completedOutputs.get(dep);
            }

            await this.runSingleStep(
              workflow,
              step,
              runId,
              traceId,
              rootSpanId,
              input,
              upstream,
              budget,
              completedOutputs,
              completedIds
            );
          } catch (err) {
            failedIds.add(step.id);
            const code = err instanceof RuntimeError ? err.code : "STEP_EXECUTION_FAILED";
            const message = err instanceof Error ? err.message : String(err);
            if (!terminalError) {
              terminalError = { code, message, failedStepId: step.id };
            }
          } finally {
            inFlightIds.delete(step.id);
          }
        })
      );
    }

    const runDuration = performance.now() - runStartMs;
    const outputsObj = Object.fromEntries(completedOutputs.entries());
    const budgetSnap = budget.snapshot();

    if (terminalError) {
      const isBudget = terminalError.code === "BUDGET_EXCEEDED";
      const terminalStatus = isBudget ? "budget_exceeded" : "dead_lettered";
      this.store.failRun(runId, terminalStatus, terminalError.code, terminalError.message);
      if (!isBudget) {
        this.store.pushDeadLetter(
          `dlq_${crypto.randomUUID().slice(0, 12)}`,
          runId,
          workflow.name,
          terminalError.failedStepId ?? "unknown",
          terminalError.code,
          terminalError.message,
          { input, completedSteps: [...completedIds] }
        );
      }
      this.metrics.recordRunFinished(terminalStatus);
      this.tracer.recordSpan({
        spanId: rootSpanId,
        traceId,
        parentSpanId: null,
        runId,
        stepId: null,
        name: `workflow:${workflow.name}`,
        status: "error",
        startedAtMs: runStartWall,
        endedAtMs: runStartWall + runDuration,
        attributes: {
          status: terminalStatus,
          errorCode: terminalError.code,
          costUsd: budgetSnap.costUsd,
        },
      });
      return {
        runId,
        traceId,
        status: terminalStatus,
        outputs: outputsObj,
        budget: budgetSnap,
        error: terminalError,
      };
    }

    this.store.completeRun(runId, outputsObj);
    this.metrics.recordRunFinished("completed");
    this.tracer.recordSpan({
      spanId: rootSpanId,
      traceId,
      parentSpanId: null,
      runId,
      stepId: null,
      name: `workflow:${workflow.name}`,
      status: "ok",
      startedAtMs: runStartWall,
      endedAtMs: runStartWall + runDuration,
      attributes: {
        stepsCompleted: completedIds.size,
        totalTokens: budgetSnap.totalTokens,
        costUsd: budgetSnap.costUsd,
      },
    });

    return {
      runId,
      traceId,
      status: "completed",
      outputs: outputsObj,
      budget: budgetSnap,
    };
  }

  private async runSingleStep<TInput>(
    _workflow: WorkflowDefinition<TInput>,
    step: AgentStepDefinition<TInput, unknown>,
    runId: string,
    traceId: string,
    rootSpanId: string,
    input: TInput,
    upstream: Record<string, unknown>,
    budget: BudgetEnforcer,
    completedOutputs: Map<string, unknown>,
    completedIds: Set<string>
  ): Promise<void> {
    const retryPolicy = step.retryPolicy ?? DEFAULT_RETRY;
    const providerKey = step.providerKey ?? "default-llm";
    const stepWallStart = Date.now();
    const stepPerfStart = performance.now();

    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= retryPolicy.maxAttempts; attempt++) {
      budget.assertWithinBudget();
      budget.recordAttempt();
      this.circuitBreakers.assertCanCall(providerKey);
      this.store.markStepRunning(runId, step.id, attempt);

      try {
        const res = await step.handler({
          runId,
          workflowName: _workflow.name,
          traceId,
          stepId: step.id,
          attempt,
          input,
          upstream,
        });

        this.circuitBreakers.recordSuccess(providerKey);
        const inTok = res.usage?.inputTokens ?? 0;
        const outTok = res.usage?.outputTokens ?? 0;
        const cost = res.usage?.costUsd ?? 0;
        budget.recordUsage(inTok, outTok, cost);

        const stepDuration = performance.now() - stepPerfStart;
        this.store.saveStepCompleted(
          runId,
          step.id,
          attempt,
          res.output,
          inTok,
          outTok,
          cost,
          stepDuration
        );
        this.metrics.recordStepExecuted(inTok, outTok, cost);
        this.tracer.recordSpan({
          traceId,
          parentSpanId: rootSpanId,
          runId,
          stepId: step.id,
          name: `step:${step.id}`,
          status: "ok",
          startedAtMs: stepWallStart,
          endedAtMs: stepWallStart + stepDuration,
          attributes: { attempts: attempt, providerKey, costUsd: cost },
        });

        completedOutputs.set(step.id, res.output);
        completedIds.add(step.id);
        return;
      } catch (err) {
        lastErr = err;
        if (err instanceof RuntimeError && (err.code === "BUDGET_EXCEEDED" || err.code === "CIRCUIT_OPEN")) {
          const dur = performance.now() - stepPerfStart;
          this.store.saveStepFailed(runId, step.id, attempt, err.message, dur);
          this.tracer.recordSpan({
            traceId,
            parentSpanId: rootSpanId,
            runId,
            stepId: step.id,
            name: `step:${step.id}`,
            status: "error",
            startedAtMs: stepWallStart,
            endedAtMs: stepWallStart + dur,
            attributes: { attempt, errorCode: err.code },
          });
          throw err;
        }

        this.circuitBreakers.recordFailure(providerKey);
        const canRetry = attempt < retryPolicy.maxAttempts && isRetryableError(err);
        if (!canRetry) break;

        this.metrics.recordRetry();
        await sleepMs(computeBackoffMs(attempt, retryPolicy));
      }
    }

    const dur = performance.now() - stepPerfStart;
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    this.store.saveStepFailed(runId, step.id, retryPolicy.maxAttempts, msg, dur);
    this.tracer.recordSpan({
      traceId,
      parentSpanId: rootSpanId,
      runId,
      stepId: step.id,
      name: `step:${step.id}`,
      status: "error",
      startedAtMs: stepWallStart,
      endedAtMs: stepWallStart + dur,
      attributes: { attempts: retryPolicy.maxAttempts, error: msg },
    });
    throw lastErr instanceof Error ? lastErr : new RuntimeError("STEP_EXECUTION_FAILED", msg);
  }
}
