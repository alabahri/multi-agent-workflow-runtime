# ADR-001: Durable SQLite WAL Checkpointing & Topological DAG Execution for Multi-Agent Workflows

- **Status:** Accepted
- **Date:** 2026-12-17
- **Author:** Ala Bahri

---

## Context

Multi-agent LLM pipelines frequently combine parallel tool/research calls with sequential synthesis and external delivery. Executing those graphs purely in memory creates major reliability and cost gaps:
1. If Step 3 fails on a transient network error or worker restart, re-running from scratch **re-pays LLM token costs** for Steps 1 and 2.
2. Unbounded agent loops can silently drain token budgets if circuit breakers and hard USD/token ceilings are absent.
3. Debugging parallel branches without W3C trace hierarchy makes tail latency opaque.

---

## Decision

1. **Deterministic Topological Scheduler (`dagScheduler.ts`):**
   - Validates every `WorkflowDefinition` upfront using Kahn's algorithm—rejecting dependency cycles (`DAG_CYCLE_DETECTED`) and missing dependencies (`DAG_UNKNOWN_DEPENDENCY`).
   - Dispatches ready steps concurrently up to `maxConcurrency`.

2. **Durable Step Checkpoints in SQLite WAL (`checkpointStore.ts`):**
   - Completed step outputs, token counts, and USD costs persist atomically inside `BEGIN IMMEDIATE` transactions.
   - `resumeRun(workflow, runId)` hydrates completed outputs and resumes **only** incomplete downstream nodes (`callCount === 1` guaranteed for previously completed upstream agents).

3. **Three-Layer Failure Guardrails:**
   - **Pre-step `BudgetEnforcer`:** Hard abort (`BUDGET_EXCEEDED`) when `costUsd`, `totalTokens`, or `totalStepAttempts` reaches configured caps.
   - **Per-Provider `CircuitBreakerRegistry`:** `CLOSED -> OPEN -> HALF_OPEN -> CLOSED` protection prevents hammering degraded LLM providers.
   - **Dead-Letter Queue (`dead_letter_runs`):** Captures unrecoverable payloads for operator inspection.
