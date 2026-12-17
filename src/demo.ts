import { createReferenceMultiAgentPipeline } from "./agents/referencePipeline.js";
import { DurableAgentOrchestrator } from "./runtime/orchestrator.js";
import { CheckpointStore } from "./storage/checkpointStore.js";

async function main() {
  const store = new CheckpointStore(":memory:");
  const orchestrator = new DurableAgentOrchestrator(store);
  const pipeline = createReferenceMultiAgentPipeline();

  const outcome = await orchestrator.startRun(pipeline, {
    accountName: "Northstar Logistics",
    domain: "northstar.example.com",
  });

  console.log("Run Outcome:", JSON.stringify(outcome, null, 2));
  console.log("\nTrace Waterfall:\n" + orchestrator.tracer.renderAsciiWaterfall(outcome.runId));
  console.log("\nPrometheus Metrics:\n" + orchestrator.metrics.renderPrometheusText());
  store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
