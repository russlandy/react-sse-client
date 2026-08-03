import { EventStreamParser, type SSEMessage } from '../parser/event-stream-parser.js';
import {
  SSEError,
  type SSEClientOptions,
  type SSEEvent,
  type SSEStatus,
  type Validator,
} from '../types.js';
import { Backoff } from './backoff.js';
import { Emitter } from './emitter.js';
import { IdleWatchdog } from './watchdog.js';

/** Internal handle for one active async iteration over the client. */
interface IteratorSink {
  push: (event: SSEEvent<unknown>) => void;
  finish: () => void;
}

const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_STABLE_MS = 5_000;

/**
 * A typed Server-Sent Events client built on `fetch` + `ReadableStream` +
 * `AbortController` (deliberately not the native `EventSource`, so it can send
 * an `Authorization` header and fully control reconnection).
 *
 * Consume events either by subscription or by async iteration:
 *
 * ```ts
 * const client = new SSEClient<{ tick: { n: number } }>('/events', { parse });
 * client.on('tick', (e) => console.log(e.data.n));
 * for await (const e of client) console.log(e.event, e.data);
 * ```
 *
 * @typeParam TEventMap - Maps event-type names to their (post-validation)
 *   payload types. Both `interface` and `type` declarations work; there is no
 *   index-signature constraint, so plain interfaces are accepted as-is.
 */
export class SSEClient<TEventMap = Record<string, unknown>> {
  private readonly url: string;
  private readonly options: SSEClientOptions<unknown>;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly validator: Validator<unknown> | undefined;

  private readonly backoff: Backoff;
  private readonly watchdog: IdleWatchdog;
  private readonly stableMs: number;

  private readonly dataEmitter = new Emitter<SSEEvent<unknown>>();
  private readonly openListeners = new Set<(response: Response) => void>();
  private readonly errorListeners = new Set<(error: SSEError) => void>();
  private readonly statusListeners = new Set<(status: SSEStatus) => void>();
  private readonly iterators = new Set<IteratorSink>();

  private _status: SSEStatus = 'idle';
  private lastEventId = '';
  private everOpened = false;

  // Per-connection state.
  private controller: AbortController | undefined;
  private openedAt = 0;
  private receivedFrame = false;
  private stableTimer: ReturnType<typeof setTimeout> | undefined;

  // Run-loop state.
  private running = false;
  private closed = false;
  private skipDelay = false;
  private wake: (() => void) | undefined;

  constructor(url: string, options: SSEClientOptions<TEventMap[keyof TEventMap]> = {}) {
    this.url = url;
    this.options = options as SSEClientOptions<unknown>;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
    this.validator = options.parse as Validator<unknown> | undefined;
    this.backoff = new Backoff(options.backoff);
    this.stableMs = options.stableConnectionMs ?? DEFAULT_STABLE_MS;
    this.watchdog = new IdleWatchdog(options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS, () =>
      this.onIdle(),
    );

    if (options.onOpen) this.openListeners.add(options.onOpen);
    if (options.onError) this.errorListeners.add(options.onError);
    if (options.onStatusChange) this.statusListeners.add(options.onStatusChange);

    if (options.autoConnect !== false) this.connect();
  }

  // --- Public API ----------------------------------------------------------

  /** Current lifecycle status. */
  get status(): SSEStatus {
    return this._status;
  }

  /** The most recent `Last-Event-ID` seen, replayed to the server on reconnect. */
  get lastEventIdValue(): string {
    return this.lastEventId;
  }

  /** Subscribe to a typed event. Returns an unsubscribe function. */
  on<K extends keyof TEventMap & string>(
    type: K,
    handler: (event: SSEEvent<TEventMap[K]>) => void,
  ): () => void;
  on(type: string, handler: (event: SSEEvent<unknown>) => void): () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- widest impl signature for the overloads above
  on(type: string, handler: (event: SSEEvent<any>) => void): () => void {
    return this.dataEmitter.on(type, handler);
  }

  /** Unsubscribe a handler previously registered with {@link on}. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- accept any typed handler passed back
  off(type: string, handler: (event: SSEEvent<any>) => void): void {
    this.dataEmitter.off(type, handler);
  }

  /** Add a listener for connection-open events. Returns an unsubscribe function. */
  onOpen(handler: (response: Response) => void): () => void {
    this.openListeners.add(handler);
    return () => this.openListeners.delete(handler);
  }

  /** Add a listener for transport errors. Returns an unsubscribe function. */
  onError(handler: (error: SSEError) => void): () => void {
    this.errorListeners.add(handler);
    return () => this.errorListeners.delete(handler);
  }

  /** Add a listener for status changes. Returns an unsubscribe function. */
  onStatusChange(handler: (status: SSEStatus) => void): () => void {
    this.statusListeners.add(handler);
    return () => this.statusListeners.delete(handler);
  }

  /** Start connecting (a no-op if already running). Re-opens a closed client. */
  connect(): void {
    if (this.running) return;
    this.closed = false;
    this.running = true;
    void this.runLoop().finally(() => {
      this.running = false;
    });
  }

  /** Force an immediate reconnect: drops the current connection and resets backoff. */
  reconnect(): void {
    if (this.closed) return;
    this.backoff.reset();
    this.skipDelay = true;
    this.abortCurrent();
    this.wake?.();
  }

  /** Permanently close the client. Aborts the connection and ends all iterators. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortCurrent();
    this.wake?.();
    this.watchdog.stop();
    this.stopStableTimer();
    this.setStatus('closed');
    for (const sink of [...this.iterators]) sink.finish();
    this.iterators.clear();
  }

  /** Async-iterate every data event; ends when the client is closed. */
  [Symbol.asyncIterator](): AsyncIterator<SSEEvent<unknown>> {
    const queue: SSEEvent<unknown>[] = [];
    const pending: Array<(result: IteratorResult<SSEEvent<unknown>>) => void> = [];
    let done = false;

    const sink: IteratorSink = {
      push: (event) => {
        if (done) return;
        const waiter = pending.shift();
        if (waiter) waiter({ value: event, done: false });
        else queue.push(event);
      },
      finish: () => {
        if (done) return;
        done = true;
        for (const waiter of pending.splice(0)) waiter({ value: undefined, done: true });
      },
    };

    const cleanup = () => {
      this.iterators.delete(sink);
      sink.finish();
    };

    if (this.closed) done = true;
    else this.iterators.add(sink);

    return {
      next: () => {
        const queued = queue.shift();
        if (queued) return Promise.resolve({ value: queued, done: false });
        if (done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => pending.push(resolve));
      },
      return: () => {
        cleanup();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  // --- Run loop ------------------------------------------------------------

  private async runLoop(): Promise<void> {
    while (!this.closed) {
      this.skipDelay = false;
      const outcome = await this.attemptOnce();
      if (this.closed || outcome === 'stop') break;

      if (!this.skipDelay) {
        const delay = this.backoff.next();
        this.setStatus('reconnecting');
        await this.sleep(delay);
      }
    }
    if (!this.closed) this.setStatus('closed');
  }

  private async attemptOnce(): Promise<'stop' | 'retry'> {
    const controller = new AbortController();
    this.controller = controller;
    this.setStatus(this.everOpened ? 'reconnecting' : 'connecting');

    let response: Response;
    try {
      response = await this.fetchImpl(this.buildUrl(), this.buildInit(controller.signal));
    } catch (error) {
      if (this.closed || controller.signal.aborted) return 'stop';
      this.emitError(new SSEError('Network request failed', { cause: error }));
      return 'retry';
    }

    if (this.closed) return 'stop';

    // 204 No Content is the conventional "stop reconnecting" signal.
    if (response.status === 204) return 'stop';

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 429;
      this.emitError(
        new SSEError(`Unexpected HTTP status ${response.status}`, {
          response,
          fatal: !retryable,
        }),
      );
      return retryable ? 'retry' : 'stop';
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      this.emitError(
        new SSEError(`Expected text/event-stream, got "${contentType || 'none'}"`, {
          response,
          fatal: true,
        }),
      );
      return 'stop';
    }

    if (!response.body) {
      this.emitError(new SSEError('Response has no readable body', { response, fatal: true }));
      return 'stop';
    }

    return this.consume(response, controller.signal);
  }

  private async consume(response: Response, signal: AbortSignal): Promise<'stop' | 'retry'> {
    this.everOpened = true;
    this.openedAt = this.now();
    this.receivedFrame = false;
    this.setStatus('open');
    this.notify(this.openListeners, response);

    const parser = new EventStreamParser(
      {
        onEvent: (message) => this.handleMessage(message),
        onRetry: (ms) => this.backoff.setInitialDelay(ms),
      },
      this.lastEventId,
    );

    this.startStableTimer();
    this.watchdog.kick();

    try {
      await this.pump(response.body!, parser);
    } catch (error) {
      if (!this.closed && !signal.aborted) {
        this.emitError(new SSEError('Stream read failed', { cause: error }));
      }
    } finally {
      // Carry the final id forward (covers id-only frames that never dispatch).
      this.lastEventId = parser.currentLastEventId;
      this.watchdog.stop();
      this.stopStableTimer();
      this.controller = undefined;
    }

    return this.closed ? 'stop' : 'retry';
  }

  private async pump(body: ReadableStream<Uint8Array>, parser: EventStreamParser): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          this.watchdog.kick();
          parser.feed(decoder.decode(value, { stream: true }));
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The lock may already be gone if the stream was aborted mid-read.
      }
    }
  }

  // --- Event handling ------------------------------------------------------

  private handleMessage(message: SSEMessage): void {
    this.receivedFrame = true;
    this.lastEventId = message.lastEventId;
    this.maybeResetBackoff();

    let data: unknown = message.data;
    if (this.validator) {
      try {
        data = applyValidator(this.validator, message.data);
      } catch (error) {
        // A bad payload drops just this event; the connection stays up.
        this.emitError(new SSEError('Payload validation failed', { cause: error }));
        return;
      }
    }

    const event: SSEEvent<unknown> = {
      event: message.event,
      data,
      raw: message.data,
      lastEventId: message.lastEventId,
    };

    this.dataEmitter.emit(message.event, event);
    for (const sink of [...this.iterators]) sink.push(event);
  }

  private onIdle(): void {
    this.emitError(new SSEError('Idle timeout: no data received, forcing reconnect'));
    this.abortCurrent();
  }

  private maybeResetBackoff(): void {
    if (
      this.receivedFrame &&
      this._status === 'open' &&
      this.now() - this.openedAt >= this.stableMs
    ) {
      this.backoff.reset();
    }
  }

  // --- Request building ----------------------------------------------------

  private buildUrl(): string {
    const param = this.options.lastEventId?.param;
    if (param && this.lastEventId) {
      const url = new URL(this.url, globalThis.location?.href);
      url.searchParams.set(param, this.lastEventId);
      return url.toString();
    }
    return this.url;
  }

  private buildInit(signal: AbortSignal): RequestInit {
    const headers = new Headers(this.options.headers);
    headers.set('Accept', 'text/event-stream');
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-cache');

    const sendHeader = this.options.lastEventId?.header ?? true;
    if (sendHeader && this.lastEventId) headers.set('Last-Event-ID', this.lastEventId);

    const init: RequestInit = {
      method: this.options.method ?? 'GET',
      headers,
      signal,
      cache: 'no-store',
      credentials: this.options.withCredentials ? 'include' : 'same-origin',
    };
    if (this.options.body !== undefined) init.body = this.options.body;
    return init;
  }

  // --- Small helpers -------------------------------------------------------

  private setStatus(status: SSEStatus): void {
    if (this._status === status) return;
    this._status = status;
    this.notify(this.statusListeners, status);
  }

  private emitError(error: SSEError): void {
    this.notify(this.errorListeners, error);
  }

  private notify<T>(listeners: Set<(value: T) => void>, value: T): void {
    for (const listener of [...listeners]) listener(value);
  }

  private abortCurrent(): void {
    this.controller?.abort();
    this.controller = undefined;
  }

  private startStableTimer(): void {
    this.stopStableTimer();
    if (this.stableMs <= 0) return;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined;
      this.maybeResetBackoff();
    }, this.stableMs);
  }

  private stopStableTimer(): void {
    if (this.stableTimer !== undefined) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }
}

/** Applies a validator to a raw payload, returning the typed value or throwing. */
function applyValidator(validator: Validator<unknown>, raw: string): unknown {
  if (typeof validator === 'function') return validator(raw);

  const result = validator['~standard'].validate(JSON.parse(raw));
  if (result instanceof Promise) {
    throw new Error('Asynchronous schema validation is not supported');
  }
  if (result.issues) {
    const summary = result.issues.map((issue) => issue.message).join('; ');
    throw new Error(`Schema validation failed: ${summary}`);
  }
  return result.value;
}
