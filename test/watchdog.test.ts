import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleWatchdog } from '../src/client/watchdog.js';

describe('IdleWatchdog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires onIdle after the timeout with no kick', () => {
    const onIdle = vi.fn();
    const w = new IdleWatchdog(1000, onIdle);
    w.kick();
    vi.advanceTimersByTime(999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('each kick re-arms the timer', () => {
    const onIdle = vi.fn();
    const w = new IdleWatchdog(1000, onIdle);
    w.kick();
    vi.advanceTimersByTime(800);
    w.kick(); // reset — 800ms of silence discarded
    vi.advanceTimersByTime(800);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('stop disarms the timer', () => {
    const onIdle = vi.fn();
    const w = new IdleWatchdog(1000, onIdle);
    w.kick();
    w.stop();
    vi.advanceTimersByTime(5000);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('is disabled for a non-positive timeout', () => {
    const onIdle = vi.fn();
    const w = new IdleWatchdog(0, onIdle);
    expect(w.enabled).toBe(false);
    w.kick();
    vi.advanceTimersByTime(100000);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('fires only once until re-kicked', () => {
    const onIdle = vi.fn();
    const w = new IdleWatchdog(500, onIdle);
    w.kick();
    vi.advanceTimersByTime(2000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});
