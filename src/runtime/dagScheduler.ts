import { RuntimeError, type AgentStepDefinition, type WorkflowDefinition } from "../core/types.js";

export function validateDag<TInput>(workflow: WorkflowDefinition<TInput>): string[] {
  const byId = new Map<string, AgentStepDefinition<TInput, unknown>>();
  for (const step of workflow.steps) {
    if (byId.has(step.id)) {
      throw new RuntimeError("DAG_DUPLICATE_STEP", `Duplicate step ID '${step.id}'.`);
    }
    byId.set(step.id, step);
  }

  // Verify dependencies exist and compute Kahn topological order
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of workflow.steps) {
    inDegree.set(step.id, 0);
    dependents.set(step.id, []);
  }

  for (const step of workflow.steps) {
    const deps = step.dependsOn ?? [];
    for (const dep of deps) {
      if (!byId.has(dep)) {
        throw new RuntimeError(
          "DAG_UNKNOWN_DEPENDENCY",
          `Step '${step.id}' depends on unknown step '${dep}'.`
        );
      }
      inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1);
      dependents.get(dep)!.push(step.id);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topoOrder.push(cur);
    for (const nxt of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }

  if (topoOrder.length !== workflow.steps.length) {
    throw new RuntimeError(
      "DAG_CYCLE_DETECTED",
      `Workflow '${workflow.name}' contains a dependency cycle.`
    );
  }

  return topoOrder;
}

export function getReadySteps<TInput>(
  workflow: WorkflowDefinition<TInput>,
  completedIds: Set<string>,
  inFlightIds: Set<string>,
  failedIds: Set<string>
): Array<AgentStepDefinition<TInput, unknown>> {
  const maxConc = workflow.maxConcurrency ?? workflow.steps.length;
  const availableSlots = Math.max(0, maxConc - inFlightIds.size);
  if (availableSlots === 0) return [];

  const ready: Array<AgentStepDefinition<TInput, unknown>> = [];
  for (const step of workflow.steps) {
    if (completedIds.has(step.id) || inFlightIds.has(step.id) || failedIds.has(step.id)) {
      continue;
    }
    const deps = step.dependsOn ?? [];
    if (deps.every((d) => completedIds.has(d))) {
      ready.push(step);
      if (ready.length >= availableSlots) break;
    }
  }
  return ready;
}
