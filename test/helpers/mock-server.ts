/**
 * A tiny in-memory SSE server for exercising the transport without real
 * sockets. Each `fetch` call opens a new connection whose body is a
 * `ReadableStream` you can `push()` bytes into and `close()`; aborting the
 * request's signal errors the stream so `reader.read()` rejects, exactly as a
 * real dropped connection would.
 */

export interface ResponseConfig {
  status?: number;
  /** `undefined` → `text/event-stream`. Any string sets that content-type. */
  contentType?: string;
  /** Body for non-streaming (non-200) responses. */
  body?: string | null;
}

export interface MockConnection {
  url: string;
  init: RequestInit;
  headers: Headers;
  signal: AbortSignal | undefined;
  push(text: string): void;
  close(): void;
}

export interface MockServer {
  fetchImpl: typeof fetch;
  connections: MockConnection[];
}

const encoder = new TextEncoder();

/**
 * @param responder Optional per-connection response override, keyed by the
 *   zero-based connection index. Defaults to a streaming 200.
 */
export function createServer(responder?: (index: number) => ResponseConfig): MockServer {
  const connections: MockConnection[] = [];

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input.toString();
    const index = connections.length;
    const cfg = responder?.(index) ?? {};
    const signal = init.signal ?? undefined;
    const requestHeaders = new Headers(init.headers);
    const status = cfg.status ?? 200;

    // Non-streaming responses (errors, 204, redirects): no live body.
    if (status !== 200) {
      const headers = new Headers();
      if (cfg.contentType !== undefined) headers.set('content-type', cfg.contentType);
      connections.push({
        url,
        init,
        headers: requestHeaders,
        signal,
        push: () => {},
        close: () => {},
      });
      return new Response(cfg.body ?? null, { status, headers });
    }

    // Streaming 200 response.
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });

    const abort = () => {
      try {
        controller.error(new DOMException('The operation was aborted', 'AbortError'));
      } catch {
        // Already closed/errored — ignore.
      }
    };
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }

    connections.push({
      url,
      init,
      headers: requestHeaders,
      signal,
      push: (text: string) => controller.enqueue(encoder.encode(text)),
      close: () => {
        try {
          controller.close();
        } catch {
          // Already closed — ignore.
        }
      },
    });

    const headers = new Headers({ 'content-type': cfg.contentType ?? 'text/event-stream' });
    return new Response(stream, { status: 200, headers });
  }) as typeof fetch;

  return { fetchImpl, connections };
}

/** Polls `condition` until it is truthy or the timeout elapses. */
export async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor: condition not met within timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
