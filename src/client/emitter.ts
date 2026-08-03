/**
 * Minimal string-keyed event emitter used for the SSE data channel.
 *
 * Kept deliberately tiny and untyped at this layer; {@link SSEClient} adds the
 * typed `on`/`off` overloads on top so consumers get `TEventMap`-aware handlers.
 */
export class Emitter<Payload> {
  private readonly listeners = new Map<string, Set<(value: Payload) => void>>();

  on(type: string, handler: (value: Payload) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(handler);
    return () => this.off(type, handler);
  }

  off(type: string, handler: (value: Payload) => void): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) this.listeners.delete(type);
  }

  emit(type: string, value: Payload): void {
    const set = this.listeners.get(type);
    if (!set) return;
    // Iterate a copy so a handler may unsubscribe itself without skipping peers.
    for (const handler of [...set]) handler(value);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  clear(): void {
    this.listeners.clear();
  }
}
