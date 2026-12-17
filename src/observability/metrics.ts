export class RuntimeMetrics {
  private runsCompleted = 0;
  private runsFailed = 0;
  private budgetAborts = 0;
  private stepsExecuted = 0;
  private stepRetries = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private costUsd = 0;

  recordRunFinished(status: "completed" | "failed" | "budget_exceeded" | "dead_lettered"): void {
    if (status === "completed") this.runsCompleted += 1;
    else if (status === "budget_exceeded") {
      this.budgetAborts += 1;
      this.runsFailed += 1;
    } else {
      this.runsFailed += 1;
    }
  }

  recordStepExecuted(inputTok: number, outputTok: number, costUsd: number): void {
    this.stepsExecuted += 1;
    this.inputTokens += inputTok;
    this.outputTokens += outputTok;
    this.costUsd += costUsd;
  }

  recordRetry(): void {
    this.stepRetries += 1;
  }

  renderPrometheusText(): string {
    return [
      "# HELP agent_runs_total Total multi-agent DAG runs partitioned by terminal status.",
      "# TYPE agent_runs_total counter",
      `agent_runs_total{status="completed"} ${this.runsCompleted}`,
      `agent_runs_total{status="failed"} ${this.runsFailed}`,
      "# HELP agent_steps_executed_total Total durable steps checkpointed.",
      "# TYPE agent_steps_executed_total counter",
      `agent_steps_executed_total ${this.stepsExecuted}`,
      "# HELP agent_step_retries_total Total retry attempts across agent steps.",
      "# TYPE agent_step_retries_total counter",
      `agent_step_retries_total ${this.stepRetries}`,
      "# HELP agent_budget_aborts_total Total runs halted by BudgetEnforcer.",
      "# TYPE agent_budget_aborts_total counter",
      `agent_budget_aborts_total ${this.budgetAborts}`,
      "# HELP agent_tokens_total Cumulative tokens consumed by agents.",
      "# TYPE agent_tokens_total counter",
      `agent_tokens_total{type="input"} ${this.inputTokens}`,
      `agent_tokens_total{type="output"} ${this.outputTokens}`,
      "# HELP agent_cost_usd_total Cumulative USD cost tracked across runs.",
      "# TYPE agent_cost_usd_total counter",
      `agent_cost_usd_total ${this.costUsd.toFixed(6)}`,
    ].join("\n") + "\n";
  }
}
