import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RunStatus, StepStatus, TraceSpanRecord } from "../core/types.js";

export interface WorkflowRunRow {
  run_id: string;
  workflow_name: string;
  status: RunStatus;
  input_json: string;
  output_json: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost_usd: number;
  error_code: string | null;
  error_message: string | null;
  trace_id: string;
  created_at: string;
  updated_at: string;
}

export interface StepCheckpointRow {
  run_id: string;
  step_id: string;
  status: StepStatus;
  attempts: number;
  output_json: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  duration_ms: number;
  error_message: string | null;
  updated_at: string;
}

export interface DeadLetterRow {
  id: string;
  run_id: string;
  workflow_name: string;
  failed_step_id: string;
  error_code: string;
  error_message: string;
  payload_json: string;
  created_at: string;
}

export class CheckpointStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_runs (
        run_id TEXT PRIMARY KEY,
        workflow_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'budget_exceeded', 'dead_lettered')),
        input_json TEXT NOT NULL,
        output_json TEXT,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        trace_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS step_checkpoints (
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        output_json TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        duration_ms REAL NOT NULL DEFAULT 0,
        error_message TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, step_id),
        FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS trace_spans (
        span_id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL,
        parent_span_id TEXT,
        run_id TEXT NOT NULL,
        step_id TEXT,
        name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        duration_ms REAL NOT NULL,
        attributes_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dead_letter_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        workflow_name TEXT NOT NULL,
        failed_step_id TEXT NOT NULL,
        error_code TEXT NOT NULL,
        error_message TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  createRun(runId: string, workflowName: string, input: unknown, traceId: string, stepIds: string[]): void {
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `INSERT INTO workflow_runs (run_id, workflow_name, status, input_json, trace_id, created_at, updated_at)
           VALUES (?, ?, 'running', ?, ?, ?, ?)`
        )
        .run(runId, workflowName, JSON.stringify(input ?? {}), traceId, now, now);

      const stmt = this.db.prepare(
        `INSERT INTO step_checkpoints (run_id, step_id, status, attempts, updated_at)
         VALUES (?, ?, 'pending', 0, ?)`
      );
      for (const stepId of stepIds) {
        stmt.run(runId, stepId, now);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  getRun(runId: string): WorkflowRunRow | null {
    const row = this.db
      .prepare("SELECT * FROM workflow_runs WHERE run_id = ? LIMIT 1")
      .get(runId) as unknown as WorkflowRunRow | undefined;
    return row ?? null;
  }

  getStepCheckpoints(runId: string): StepCheckpointRow[] {
    return this.db
      .prepare("SELECT * FROM step_checkpoints WHERE run_id = ?")
      .all(runId) as unknown as StepCheckpointRow[];
  }

  markRunResuming(runId: string): void {
    this.db
      .prepare("UPDATE workflow_runs SET status = 'running', error_code = NULL, error_message = NULL, updated_at = ? WHERE run_id = ?")
      .run(new Date().toISOString(), runId);
  }

  markStepRunning(runId: string, stepId: string, attempts: number): void {
    this.db
      .prepare(
        "UPDATE step_checkpoints SET status = 'running', attempts = ?, error_message = NULL, updated_at = ? WHERE run_id = ? AND step_id = ?"
      )
      .run(attempts, new Date().toISOString(), runId, stepId);
  }

  saveStepCompleted(
    runId: string,
    stepId: string,
    attempts: number,
    output: unknown,
    inputTokens: number,
    outputTokens: number,
    costUsd: number,
    durationMs: number
  ): void {
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `UPDATE step_checkpoints
           SET status = 'completed', attempts = ?, output_json = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?, duration_ms = ?, error_message = NULL, updated_at = ?
           WHERE run_id = ? AND step_id = ?`
        )
        .run(
          attempts,
          JSON.stringify(output ?? null),
          inputTokens,
          outputTokens,
          costUsd,
          Number(durationMs.toFixed(3)),
          now,
          runId,
          stepId
        );

      this.db
        .prepare(
          `UPDATE workflow_runs
           SET total_input_tokens = total_input_tokens + ?,
               total_output_tokens = total_output_tokens + ?,
               total_cost_usd = total_cost_usd + ?,
               updated_at = ?
           WHERE run_id = ?`
        )
        .run(inputTokens, outputTokens, costUsd, now, runId);

      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  saveStepFailed(runId: string, stepId: string, attempts: number, errorMessage: string, durationMs: number): void {
    this.db
      .prepare(
        `UPDATE step_checkpoints
         SET status = 'failed', attempts = ?, error_message = ?, duration_ms = ?, updated_at = ?
         WHERE run_id = ? AND step_id = ?`
      )
      .run(attempts, errorMessage, Number(durationMs.toFixed(3)), new Date().toISOString(), runId, stepId);
  }

  completeRun(runId: string, outputs: Record<string, unknown>): void {
    this.db
      .prepare(
        "UPDATE workflow_runs SET status = 'completed', output_json = ?, updated_at = ? WHERE run_id = ?"
      )
      .run(JSON.stringify(outputs), new Date().toISOString(), runId);
  }

  failRun(
    runId: string,
    status: Exclude<RunStatus, "running" | "completed">,
    errorCode: string,
    errorMessage: string
  ): void {
    this.db
      .prepare(
        "UPDATE workflow_runs SET status = ?, error_code = ?, error_message = ?, updated_at = ? WHERE run_id = ?"
      )
      .run(status, errorCode, errorMessage, new Date().toISOString(), runId);
  }

  pushDeadLetter(
    id: string,
    runId: string,
    workflowName: string,
    failedStepId: string,
    errorCode: string,
    errorMessage: string,
    payload: unknown
  ): void {
    this.db
      .prepare(
        `INSERT INTO dead_letter_runs (id, run_id, workflow_name, failed_step_id, error_code, error_message, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        runId,
        workflowName,
        failedStepId,
        errorCode,
        errorMessage,
        JSON.stringify(payload ?? {}),
        new Date().toISOString()
      );
  }

  listDeadLetters(): DeadLetterRow[] {
    return this.db
      .prepare("SELECT * FROM dead_letter_runs ORDER BY created_at DESC")
      .all() as unknown as DeadLetterRow[];
  }

  insertTraceSpan(span: TraceSpanRecord): void {
    this.db
      .prepare(
        `INSERT INTO trace_spans (span_id, trace_id, parent_span_id, run_id, step_id, name, status, started_at, ended_at, duration_ms, attributes_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        span.span_id,
        span.trace_id,
        span.parent_span_id,
        span.run_id,
        span.step_id,
        span.name,
        span.status,
        span.started_at,
        span.ended_at,
        Number(span.duration_ms.toFixed(3)),
        span.attributes_json
      );
  }

  getTraceSpans(runId: string): TraceSpanRecord[] {
    return this.db
      .prepare("SELECT * FROM trace_spans WHERE run_id = ? ORDER BY started_at ASC")
      .all(runId) as unknown as TraceSpanRecord[];
  }

  close(): void {
    this.db.close();
  }
}
