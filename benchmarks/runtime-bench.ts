import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createReferenceMultiAgentPipeline } from "../src/agents/referencePipeline.js";
import { DurableAgentOrchestrator } from "../src/runtime/orchestrator.js";
import { CheckpointStore } from "../src/storage/checkpointStore.js";

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-rt-bench-"));
  const dbPath = path.join(tmpDir, "runtime-bench.db");
  const store = new CheckpointStore(dbPath);
  const orchestrator = new DurableAgentOrchestrator(store);
  const pipeline = createReferenceMultiAgentPipeline();

  const runs = 500;
  const latencies: number[] = [];

  for (let i = 0; i < 20; i++) {
    await orchestrator.startRun(pipeline, { accountName: `Warmup-${i}`, domain: "warmup.example.com" });
  }

  const t0 = performance.now();
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const res = await orchestrator.startRun(pipeline, {
      accountName: `Account-${i}`,
      domain: `acct-${i}.example.com`,
    });
    if (res.status !== "completed") throw new Error(`Run ${i} failed: ${JSON.stringify(res)}`);
    latencies.push(performance.now() - start);
  }
  const totalMs = performance.now() - t0;

  latencies.sort((a, b) => a - b);
  const totalSteps = runs * pipeline.steps.length;
  console.log("=== DurableAgentOrchestrator 5-Step Parallel DAG Benchmark (SQLite WAL Checkpoints + W3C Spans) ===");
  console.log(`Runtime: Node ${process.version} | Platform: ${process.platform}/${process.arch}`);
  console.log(`Runs: ${runs} | Durable Step Checkpoints: ${totalSteps} | Total Time: ${totalMs.toFixed(1)} ms`);
  console.log(
    `Throughput: ${(runs / (totalMs / 1000)).toFixed(1)} runs/sec (${(totalSteps / (totalMs / 1000)).toFixed(1)} steps/sec)`
  );
  console.log(
    `Run Latency: p50=${percentile(latencies, 50).toFixed(3)}ms | p95=${percentile(latencies, 95).toFixed(3)}ms | p99=${percentile(latencies, 99).toFixed(3)}ms`
  );

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
