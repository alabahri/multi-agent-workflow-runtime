import { describe, expect, it } from "vitest";
import type { WorkflowDefinition } from "../src/core/types.js";
import { CircuitBreakerRegistry } from "../src/guardrails/circuitBreaker.js";
import { DurableAgentOrchestrator } from "../src/runtime/orchestrator.js";
import { CheckpointStore } from "../src/storage/checkpointStore.js";

describe("Budget Guardrails, Circuit Breaker, Retries & W3C Tracing", () => {
  it("halts execution cleanly when token/USD budget is exceeded before downstream steps run", async () => {
    const store = new CheckpointStore(":memory:");
    const orchestrator = new DurableAgentOrchestrator(store);
    let step2Called = false;

    const workflow: WorkflowDefinition = {
      name: "budget-cap-test",
      budgetPolicy: { maxCostUsd: 0.01, maxTotalTokens: 1000, maxStepAttempts: 5 },
      steps: [
        {
          id: "step1",
          name: "Expensive Step",
          handler: async () => ({
            output: { done: true },
            usage: { inputTokens: 800, outputTokens: 300, costUsd: 0.02 },
          }),
        },
        {
          id: "step2",
          name: "Should Not Run",
          dependsOn: ["step1"],
          handler: async () => {
            step2Called = true;
            return { output: { ok: true } };
          },
        },
      ],
    };

    const res = await orchestrator.startRun(workflow, {});
    expect(res.status).toBe("budget_exceeded");
    expect(res.error?.code).toBe("BUDGET_EXCEEDED");
    expect(step2Called).toBe(false);
    store.close();
  });

  it("transitions Circuit Breaker CLOSED -> OPEN -> HALF_OPEN -> CLOSED and retries transient 503s", async () => {
    let clock = 1_000_000;
    const cb = new CircuitBreakerRegistry(2, 5000, () => clock);

    expect(cb.getState("anthropic")).toBe("CLOSED");
    cb.recordFailure("anthropic");
    expect(cb.getState("anthropic")).toBe("CLOSED");
    cb.recordFailure("anthropic");
    expect(cb.getState("anthropic")).toBe("OPEN");
    expect(() => cb.assertCanCall("anthropic")).toThrowError(/OPEN/);

    clock += 5001;
    expect(cb.getState("anthropic")).toBe("HALF_OPEN");
    cb.recordSuccess("anthropic");
    expect(cb.getState("anthropic")).toBe("CLOSED");

    // Transient retry recovery + W3C trace hierarchy
    const store = new CheckpointStore(":memory:");
    const orchestrator = new DurableAgentOrchestrator(store);
    let attempts = 0;

    const wf: WorkflowDefinition = {
      name: "retry-and-trace",
      budgetPolicy: { maxCostUsd: 1, maxTotalTokens: 10_000, maxStepAttempts: 6 },
      steps: [
        {
          id: "flaky",
          name: "Flaky LLM Call",
          retryPolicy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 },
          handler: async () => {
            attempts += 1;
            if (attempts < 3) throw new Error("503 Service Unavailable transient");
            return { output: "recovered", usage: { inputTokens: 100, outputTokens: 25, costUsd: 0.001 } };
          },
        },
      ],
    };

    const res = await orchestrator.startRun(wf, {});
    expect(res.status).toBe("completed");
    expect(attempts).toBe(3);

    const trace = orchestrator.tracer.exportTrace(res.runId);
    expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
    const stepSpan = trace.spans.find((s) => s.step_id === "flaky");
    const rootSpan = trace.spans.find((s) => s.parent_span_id === null);
    expect(rootSpan).toBeTruthy();
    expect(stepSpan?.parent_span_id).toBe(rootSpan?.span_id);
    expect(orchestrator.metrics.renderPrometheusText()).toContain("agent_step_retries_total 2");

    store.close();
  });
});
