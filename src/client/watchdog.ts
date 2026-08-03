/**
 * Idle watchdog guarding against half-open connections.
 *
 * A TCP connection can stay "established" while no data flows — a dropped
 * peer, a dead proxy — and `reader.read()` will then hang indefinitely. The
 * watchdog arms a timer that must be re-armed by {@link kick} on every byte
 * received; if the timer fires first, {@link onIdle} runs (the transport uses
 * it to abort and reconnect).
 */
export class IdleWatchdog {
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * @param timeoutMs Milliseconds of silence tolerated before firing. Values
   *   `<= 0` disable the watchdog entirely.
   * @param onIdle Invoked once when the idle timeout elapses without a kick.
   */
  constructor(
    private readonly timeoutMs: number,
    private readonly onIdle: () => void,
  ) {}

  /** Whether the watchdog is active (positive timeout). */
  get enabled(): boolean {
    return this.timeoutMs > 0;
  }

  /** Record activity: (re)arm the idle timer. */
  kick(): void {
    if (!this.enabled) return;
    this.stop();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.onIdle();
    }, this.timeoutMs);
  }

  /** Disarm the timer (e.g. when the connection closes). */
  stop(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
