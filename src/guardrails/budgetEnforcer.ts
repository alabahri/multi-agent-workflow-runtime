import { RuntimeError, type BudgetPolicy } from "../core/types.js";

export interface BudgetSnapshot {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  totalStepAttempts: number;
}

export class BudgetEnforcer {
  private inputTokens: number;
  private outputTokens: number;
  private costUsd: number;
  private totalStepAttempts = 0;

  constructor(
    private readonly policy: BudgetPolicy,
    initial: Partial<BudgetSnapshot> = {}
  ) {
    this.inputTokens = initial.inputTokens ?? 0;
    this.outputTokens = initial.outputTokens ?? 0;
    this.costUsd = initial.costUsd ?? 0;
  }

  assertWithinBudget(): void {
    const totalTokens = this.inputTokens + this.outputTokens;
    if (this.costUsd >= this.policy.maxCostUsd) {
      throw new RuntimeError(
        "BUDGET_EXCEEDED",
        `Run cost $${this.costUsd.toFixed(4)} reached cap $${this.policy.maxCostUsd.toFixed(4)}.`
      );
    }
    if (totalTokens >= this.policy.maxTotalTokens) {
      throw new RuntimeError(
        "BUDGET_EXCEEDED",
        `Run token usage (${totalTokens}) reached cap (${this.policy.maxTotalTokens}).`
      );
    }
    if (this.totalStepAttempts >= this.policy.maxStepAttempts) {
      throw new RuntimeError(
        "BUDGET_EXCEEDED",
        `Total step attempts (${this.totalStepAttempts}) reached cap (${this.policy.maxStepAttempts}).`
      );
    }
  }

  recordAttempt(): void {
    this.totalStepAttempts += 1;
    if (this.totalStepAttempts > this.policy.maxStepAttempts) {
      throw new RuntimeError(
        "BUDGET_EXCEEDED",
        `Total step attempts (${this.totalStepAttempts}) exceeded cap (${this.policy.maxStepAttempts}).`
      );
    }
  }

  recordUsage(inputTokens: number, outputTokens: number, costUsd: number): void {
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
    this.costUsd += costUsd;
  }

  snapshot(): BudgetSnapshot {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      costUsd: Number(this.costUsd.toFixed(6)),
      totalStepAttempts: this.totalStepAttempts,
    };
  }
}
