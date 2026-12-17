import { RuntimeError } from "../core/types.js";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

interface ProviderBucket {
  state: CircuitState;
  failures: number;
  openedAt: number | null;
}

export class CircuitBreakerRegistry {
  private readonly buckets = new Map<string, ProviderBucket>();

  constructor(
    private readonly failureThreshold = 3,
    private readonly cooldownMs = 30_000,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  private getBucket(providerKey: string): ProviderBucket {
    let b = this.buckets.get(providerKey);
    if (!b) {
      b = { state: "CLOSED", failures: 0, openedAt: null };
      this.buckets.set(providerKey, b);
    }
    return b;
  }

  getState(providerKey: string): CircuitState {
    const b = this.getBucket(providerKey);
    if (b.state === "OPEN" && b.openedAt !== null && this.nowFn() - b.openedAt >= this.cooldownMs) {
      b.state = "HALF_OPEN";
    }
    return b.state;
  }

  assertCanCall(providerKey: string): void {
    const state = this.getState(providerKey);
    if (state === "OPEN") {
      throw new RuntimeError(
        "CIRCUIT_OPEN",
        `Circuit breaker OPEN for provider '${providerKey}'. Failing fast during cooldown.`,
        false
      );
    }
  }

  recordSuccess(providerKey: string): void {
    const b = this.getBucket(providerKey);
    b.state = "CLOSED";
    b.failures = 0;
    b.openedAt = null;
  }

  recordFailure(providerKey: string): CircuitState {
    const b = this.getBucket(providerKey);
    b.failures += 1;
    if (b.state === "HALF_OPEN" || b.failures >= this.failureThreshold) {
      b.state = "OPEN";
      b.openedAt = this.nowFn();
    }
    return b.state;
  }
}
