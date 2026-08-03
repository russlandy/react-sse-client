import { describe, expect, it } from 'vitest';
import { Backoff } from '../src/client/backoff.js';

describe('Backoff', () => {
  it('follows the documented progression without jitter', () => {
    const b = new Backoff({ initialMs: 1000, factor: 2, maxMs: 30000, jitter: false });
    const delays = Array.from({ length: 7 }, () => b.next());
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('caps at maxMs', () => {
    const b = new Backoff({ initialMs: 1000, factor: 10, maxMs: 5000, jitter: false });
    expect(b.next()).toBe(1000);
    expect(b.next()).toBe(5000); // 10000 capped
    expect(b.next()).toBe(5000);
  });

  it('reset returns to the initial delay', () => {
    const b = new Backoff({ initialMs: 1000, factor: 2, jitter: false });
    b.next(); // 1000
    b.next(); // 2000
    expect(b.attempts).toBe(2);
    b.reset();
    expect(b.attempts).toBe(0);
    expect(b.next()).toBe(1000);
  });

  it('peek reports the base delay without advancing', () => {
    const b = new Backoff({ initialMs: 1000, factor: 2, jitter: false });
    expect(b.peek()).toBe(1000);
    b.next();
    expect(b.peek()).toBe(2000);
    expect(b.attempts).toBe(1); // peek did not advance
  });

  it('applies full jitter within [floor, cap] using the injected RNG', () => {
    const b = new Backoff({ initialMs: 1000, factor: 2, maxMs: 30000 }, () => 0.5);
    // attempt 0: cap 1000, floor 1000 → exactly 1000 (no room to jitter)
    expect(b.next()).toBe(1000);
    // attempt 1: cap 2000, floor 1000 → 1000 + 0.5*1000 = 1500
    expect(b.next()).toBe(1500);
    // attempt 2: cap 4000, floor 1000 → 1000 + 0.5*3000 = 2500
    expect(b.next()).toBe(2500);
  });

  it('jitter never drops below the initial floor and never exceeds the cap', () => {
    const low = new Backoff({ initialMs: 1000, factor: 2 }, () => 0);
    const high = new Backoff({ initialMs: 1000, factor: 2 }, () => 1);
    for (let i = 0; i < 6; i++) {
      const lo = low.next();
      expect(lo).toBeGreaterThanOrEqual(1000);
    }
    high.next(); // 1000
    expect(high.next()).toBe(2000); // rng=1 → full cap
  });

  it('setInitialDelay overrides the base and is clamped to maxMs', () => {
    const b = new Backoff({ initialMs: 1000, factor: 2, maxMs: 10000, jitter: false });
    b.setInitialDelay(3000); // e.g. server retry: 3000
    expect(b.next()).toBe(3000);
    expect(b.next()).toBe(6000);
    b.reset();
    b.setInitialDelay(999999); // clamped to maxMs
    expect(b.next()).toBe(10000);
  });
});
