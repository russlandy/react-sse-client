import type { BackoffOptions } from '../types.js';

/**
 * Exponential-backoff schedule with optional full jitter.
 *
 * The base (un-jittered) progression for the defaults — `initialMs: 1000`,
 * `factor: 2`, `maxMs: 30000` — is `1s → 2s → 4s → 8s → 16s → 30s (cap)`.
 *
 * The counter is advanced by {@link next} and only zeroed by {@link reset},
 * which the transport calls after a *stable* connection so that a flapping
 * uplink cannot pin the delay at its minimum.
 */
export class Backoff {
  private initialMs: number;
  private readonly maxMs: number;
  private readonly factor: number;
  private readonly jitter: boolean;
  private readonly random: () => number;

  private attempt = 0;

  constructor(options: BackoffOptions = {}, random: () => number = Math.random) {
    this.initialMs = options.initialMs ?? 1000;
    this.maxMs = options.maxMs ?? 30000;
    this.factor = options.factor ?? 2;
    this.jitter = options.jitter ?? true;
    this.random = random;
  }

  /** Number of times {@link next} has been called since the last {@link reset}. */
  get attempts(): number {
    return this.attempt;
  }

  /** The base (un-jittered) delay the *next* {@link next} call would build on. */
  peek(): number {
    return this.base(this.attempt);
  }

  /** Returns the delay (ms) for the next attempt and advances the counter. */
  next(): number {
    const capped = this.base(this.attempt);
    this.attempt += 1;
    if (!this.jitter) return capped;

    // Full jitter, but never below the initial delay, so a large computed
    // window can't collapse into a near-instant retry that hammers the server.
    const floor = Math.min(this.initialMs, capped);
    return Math.round(floor + this.random() * (capped - floor));
  }

  /** Reset the attempt counter — call only after a connection proves stable. */
  reset(): void {
    this.attempt = 0;
  }

  /**
   * Override the base delay, e.g. in response to a server `retry:` field.
   * Clamped to `[1, maxMs]`.
   */
  setInitialDelay(ms: number): void {
    this.initialMs = Math.max(1, Math.min(ms, this.maxMs));
  }

  private base(attempt: number): number {
    return Math.min(this.initialMs * Math.pow(this.factor, attempt), this.maxMs);
  }
}
