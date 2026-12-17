import crypto from "node:crypto";
import type { TraceSpanRecord } from "../core/types.js";
import type { CheckpointStore } from "../storage/checkpointStore.js";

export function generateW3cTraceId(): string {
  return crypto.randomBytes(16).toString("hex");
}

export function generateSpanId(): string {
  return crypto.randomBytes(8).toString("hex");
}

export class RuntimeTracer {
  constructor(private readonly store: CheckpointStore) {}

  recordSpan(params: {
    spanId?: string;
    traceId: string;
    parentSpanId: string | null;
    runId: string;
    stepId: string | null;
    name: string;
    status: "ok" | "error";
    startedAtMs: number;
    endedAtMs: number;
    attributes?: Record<string, unknown>;
  }): TraceSpanRecord {
    const span: TraceSpanRecord = {
      span_id: params.spanId ?? generateSpanId(),
      trace_id: params.traceId,
      parent_span_id: params.parentSpanId,
      run_id: params.runId,
      step_id: params.stepId,
      name: params.name,
      status: params.status,
      started_at: new Date(params.startedAtMs).toISOString(),
      ended_at: new Date(params.endedAtMs).toISOString(),
      duration_ms: Math.max(0, params.endedAtMs - params.startedAtMs),
      attributes_json: JSON.stringify(params.attributes ?? {}),
    };
    this.store.insertTraceSpan(span);
    return span;
  }

  exportTrace(runId: string): { traceId: string | null; spans: TraceSpanRecord[] } {
    const spans = this.store.getTraceSpans(runId);
    return {
      traceId: spans[0]?.trace_id ?? null,
      spans,
    };
  }

  renderAsciiWaterfall(runId: string): string {
    const spans = this.store.getTraceSpans(runId);
    if (spans.length === 0) return "(no spans recorded)";
    return spans
      .map((s) => {
        const indent = s.parent_span_id ? "  ├─ " : "● ";
        return `${indent}${s.name.padEnd(28)} [${s.status.toUpperCase()}] ${s.duration_ms.toFixed(2)}ms (span=${s.span_id.slice(0, 8)})`;
      })
      .join("\n");
  }
}
