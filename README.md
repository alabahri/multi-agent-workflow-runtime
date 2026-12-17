# Durable Multi-Agent Workflow Runtime (`multi-agent-workflow-runtime`)

[![CI](https://github.com/alabahri/multi-agent-workflow-runtime/actions/workflows/ci.yml/badge.svg)](https://github.com/alabahri/multi-agent-workflow-runtime/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js 24](https://img.shields.io/badge/Node.js-24_WAL-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Vitest](https://img.shields.io/badge/Tests-4%2F4_Passing-10B981?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-1E293B?style=flat-square)

A durable, dependency-scheduled **multi-agent DAG runtime** in strict TypeScript on Node 24 (`node:sqlite` WAL), engineered with **crash-safe step checkpointing**, **hard USD/token budget kill switches**, **3-state circuit breakers**, **dead-letter routing**, **W3C trace waterfalls**, and **Prometheus metrics**.

---

## Measured DAG Runtime Throughput & Latency

Captured directly from [`benchmarks/runtime-bench.ts`](benchmarks/runtime-bench.ts) (`npm run bench`) running **500 complete 5-step parallel fan-out/fan-in DAG executions** (`2,500` durable disk SQLite WAL step checkpoints + W3C root/child trace spans):

| Metric | Measured Value |
|---|---|
| **Environment** | Node `v24.11.1` · Windows x64 · Disk SQLite WAL |
| **Workload** | `500` parallel 5-step DAG runs (`+20` warmup) · `2,500` durable step checkpoints |
| **Sustained Throughput** | **`37.9 runs/sec`** (**`189.4 durable steps/sec`**) across `13,202.3 ms` |
| **Run Latency (`p50`)** | **`25.724 ms`** per full 5-step DAG run |
| **Run Tail Latency (`p95` / `p99`)** | **`32.202 ms`** / **`42.580 ms`** |

---

## Architecture & Crash-Safe Resume Flow

![Architecture](docs/architecture.png)

```mermaid
flowchart LR
  IN[WorkflowDefinition DAG] --> VAL[Kahn Topological Sort + Cycle Check]
  VAL --> RDY[Parallel Ready Frontier <= maxConcurrency]
  RDY --> BDG[Pre-Step BudgetEnforcer USD/Tokens/Attempts]
  BDG --> CB[CircuitBreaker OPEN/HALF_OPEN/CLOSED]
  CB --> EXE[Execute Agent Step + Retry Exponential Backoff]
  EXE -- Success --> CHK[SQLite WAL Atomic Checkpoint + Trace Span]
  CHK --> RDY
  EXE -- Unrecoverable --> DLQ[Persist to dead_letter_runs]
  DLQ -. resumeRun runId .-> RDY
```

---

## Engineering Highlights

| Capability | Implementation | File |
|---|---|---|
| **Cycle-Safe DAG Scheduler** | Kahn topological validation rejecting cycles (`DAG_CYCLE_DETECTED`) and missing deps (`DAG_UNKNOWN_DEPENDENCY`), dispatching parallel branches up to `maxConcurrency` | [`src/runtime/dagScheduler.ts`](src/runtime/dagScheduler.ts) |
| **Durable Checkpoint & Resume** | Persists step JSON + token usage in SQLite WAL; `resumeRun(runId)` skips all completed nodes (`callCount === 1` guaranteed) | [`src/runtime/orchestrator.ts`](src/runtime/orchestrator.ts) |
| **Hard Cost & Token Kill Switch** | Enforces `maxCostUsd`, `maxTotalTokens`, and `maxStepAttempts` prior to every step (`BUDGET_EXCEEDED`) | [`src/guardrails/budgetEnforcer.ts`](src/guardrails/budgetEnforcer.ts) |
| **3-State Circuit Breaker** | Per-provider `CLOSED -> OPEN -> HALF_OPEN -> CLOSED` fast-fail protection during upstream outages | [`src/guardrails/circuitBreaker.ts`](src/guardrails/circuitBreaker.ts) |
| **W3C Tracing & Prometheus** | 32-hex `traceId` + 16-hex `spanId` parent/child spans, ASCII waterfall view, and `agent_*` Prometheus counters | [`src/observability/tracer.ts`](src/observability/tracer.ts) |

---

## Quick Start

```bash
git clone https://github.com/alabahri/multi-agent-workflow-runtime.git
cd multi-agent-workflow-runtime
npm install
npm run typecheck
npm test
npm run demo
npm run bench
```

See [ADR-001: Durable SQLite WAL Checkpointing & Topological DAG Execution](docs/ADR-001-durable-wal-checkpointing-and-dag-execution.md).

---

## Author & License

Built by **Ala Bahri** · [GitHub](https://github.com/alabahri) · Released under the [MIT License](LICENSE).
