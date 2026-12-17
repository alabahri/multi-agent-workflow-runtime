import { describe, expect, it } from "vitest";
import { RuntimeError, type WorkflowDefinition } from "../src/core/types.js";
import { validateDag } from "../src/runtime/dagScheduler.js";
import { DurableAgentOrchestrator } from "../src/runtime/orchestrator.js";
import { CheckpointStore } from "../src/storage/checkpointStore.js";

describe("DAG Scheduler & Durable Checkpoint Recovery", () => {
  it("rejects dependency cycles and unknown step references", () => {
    const cyclic: WorkflowDefinition = {
      name: "cyclic",
      budgetPolicy: { maxCostUsd: 1, maxTotalTokens: 1000, maxStepAttempts: 10 },
      steps: [
        { id: "a", name: "A", dependsOn: ["b"], handler: async () => ({ output: 1 }) },
        { id: "b", name: "B", dependsOn: ["a"], handler: async () => ({ output: 2 }) },
      ],
    };
    expect(() => validateDag(cyclic)).toThrowError(RuntimeError);

    const unknownDep: WorkflowDefinition = {
      name: "unknown",
      budgetPolicy: { maxCostUsd: 1, maxTotalTokens: 1000, maxStepAttempts: 10 },
      steps: [{ id: "a", name: "A", dependsOn: ["ghost"], handler: async () => ({ output: 1 }) }],
    };
    expect(() => validateDag(unknownDep)).toThrowError(/unknown step/i);
  });

  it("resumes crashed multi-agent DAG from SQLite checkpoints without re-executing completed steps", async () => {
    const store = new CheckpointStore(":memory:");
    const orchestrator = new DurableAgentOrchestrator(store);

    const callCounts: Record<string, number> = {
      intake: 0,
      research: 0,
      compliance: 0,
      synthesis: 0,
    };
    let shouldCrashSynthesis = true;

    const workflow: WorkflowDefinition<{ topic: string }> = {
      name: "crash-recovery-dag",
      maxConcurrency: 2,
      budgetPolicy: { maxCostUsd: 1.0, maxTotalTokens: 50_000, maxStepAttempts: 10 },
      steps: [
        {
          id: "intake",
          name: "Intake",
          handler: async (ctx) => {
            callCounts.intake += 1;
            return { output: { topic: ctx.input.topic }, usage: { inputTokens: 50, outputTokens: 20, costUsd: 0.001 } };
          },
        },
        {
          id: "research",
          name: "Research",
          dependsOn: ["intake"],
          handler: async () => {
            callCounts.research += 1;
            return { output: { facts: ["fact-1"] }, usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.002 } };
          },
        },
        {
          id: "compliance",
          name: "Compliance",
          dependsOn: ["intake"],
          handler: async () => {
            callCounts.compliance += 1;
            return { output: { ok: true }, usage: { inputTokens: 60, outputTokens: 20, costUsd: 0.001 } };
          },
        },
        {
          id: "synthesis",
          name: "Synthesis",
          dependsOn: ["research", "compliance"],
          retryPolicy: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 5 },
          handler: async (ctx) => {
            callCounts.synthesis += 1;
            if (shouldCrashSynthesis) {
              throw new Error("Simulated worker crash during synthesis");
            }
            return {
              output: { final: `OK:${(ctx.upstream.research as { facts: string[] }).facts[0]}` },
              usage: { inputTokens: 120, outputTokens: 60, costUsd: 0.003 },
            };
          },
        },
      ],
    };

    const crashed = await orchestrator.startRun(workflow, { topic: "MCP Security" }, "run-crash-1");
    expect(crashed.status).toBe("dead_lettered");
    expect(crashed.error?.failedStepId).toBe("synthesis");
    expect(store.listDeadLetters().length).toBe(1);
    expect(callCounts).toEqual({ intake: 1, research: 1, compliance: 1, synthesis: 1 });

    // Recover and resume the exact runId
    shouldCrashSynthesis = false;
    const resumed = await orchestrator.resumeRun(workflow, "run-crash-1");
    expect(resumed.status).toBe("completed");
    expect(resumed.outputs.synthesis).toEqual({ final: "OK:fact-1" });
    // Crucial proof: upstream completed steps NEVER ran a second time
    expect(callCounts).toEqual({ intake: 1, research: 1, compliance: 1, synthesis: 2 });

    store.close();
  });
});
