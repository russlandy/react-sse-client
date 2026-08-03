import { describe, expect, it, vi } from 'vitest';
import { Emitter } from '../src/client/emitter.js';

describe('Emitter', () => {
  it('emits to all listeners of a type', () => {
    const e = new Emitter<number>();
    const a = vi.fn();
    const b = vi.fn();
    e.on('x', a);
    e.on('x', b);
    e.emit('x', 5);
    expect(a).toHaveBeenCalledWith(5);
    expect(b).toHaveBeenCalledWith(5);
  });

  it('emit is a no-op for a type with no listeners', () => {
    const e = new Emitter<number>();
    expect(() => e.emit('none', 1)).not.toThrow();
  });

  it('the returned unsubscribe stops delivery', () => {
    const e = new Emitter<number>();
    const fn = vi.fn();
    const off = e.on('x', fn);
    off();
    e.emit('x', 1);
    expect(fn).not.toHaveBeenCalled();
    expect(e.listenerCount('x')).toBe(0);
  });

  it('off removes a specific handler', () => {
    const e = new Emitter<number>();
    const a = vi.fn();
    const b = vi.fn();
    e.on('x', a);
    e.on('x', b);
    e.off('x', a);
    e.emit('x', 1);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    expect(e.listenerCount('x')).toBe(1);
  });

  it('off is a no-op for an unknown type', () => {
    const e = new Emitter<number>();
    expect(() => e.off('nope', vi.fn())).not.toThrow();
  });

  it('a handler can unsubscribe itself mid-emit without skipping peers', () => {
    const e = new Emitter<number>();
    const calls: string[] = [];
    const first = () => {
      calls.push('first');
      e.off('x', first);
    };
    const second = () => calls.push('second');
    e.on('x', first);
    e.on('x', second);
    e.emit('x', 1);
    expect(calls).toEqual(['first', 'second']);
  });

  it('clear removes every listener', () => {
    const e = new Emitter<number>();
    e.on('x', vi.fn());
    e.on('y', vi.fn());
    e.clear();
    expect(e.listenerCount('x')).toBe(0);
    expect(e.listenerCount('y')).toBe(0);
  });
});
