import { RuntimeError, type RetryPolicy } from "../core/types.js";

export function isRetryableError(err: unknown): boolean {
  if (err instanceof RuntimeError) {
    return err.retryable;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/429|502|503|504|ECONNRESET|ETIMEDOUT|transient|rate.?limit/i.test(msg)) {
    return true;
  }
  return false;
}

export function computeBackoffMs(attempt: number, policy: RetryPolicy): number {
  const mult = policy.backoffMultiplier ?? 2;
  const raw = policy.baseDelayMs * Math.pow(mult, Math.max(0, attempt - 1));
  return Math.min(raw, policy.maxDelayMs);
}

export async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}
