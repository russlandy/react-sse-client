import { afterEach, describe, expect, it } from 'vitest';
import { SSEClient } from '../src/client/sse-client.js';
import type { SSEError, SSEEvent, StandardSchemaV1 } from '../src/types.js';
import { createServer, waitFor } from './helpers/mock-server.js';

const URL_SSE = 'http://example.test/sse';
const fastBackoff = { initialMs: 10, maxMs: 40, jitter: false } as const;

// Track clients so every test tears its connection down.
const clients: SSEClient<Record<string, unknown>>[] = [];
function track<M extends Record<string, unknown>>(client: SSEClient<M>): SSEClient<M> {
  clients.push(client as unknown as SSEClient<Record<string, unknown>>);
  return client;
}
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

describe('SSEClient — connection & events', () => {
  it('opens a connection and delivers a message', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    const received: SSEEvent<unknown>[] = [];
    client.on('message', (e) => received.push(e));

    await waitFor(() => client.status === 'open');
    connections[0]!.push('data: hello\n\n');
    await waitFor(() => received.length === 1);

    expect(received[0]).toMatchObject({ event: 'message', data: 'hello', raw: 'hello' });
    expect(connections[0]!.headers.get('Accept')).toBe('text/event-stream');
  });

  it('routes custom event types to their listeners', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    const ticks: unknown[] = [];
    client.on('tick', (e) => ticks.push(e.data));

    await waitFor(() => client.status === 'open');
    connections[0]!.push('event: tick\ndata: 1\n\nevent: tick\ndata: 2\n\n');
    await waitFor(() => ticks.length === 2);

    expect(ticks).toEqual(['1', '2']);
  });

  it('notifies status changes: connecting → open', async () => {
    const { fetchImpl } = createServer();
    const seen: string[] = [];
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        onStatusChange: (s) => seen.push(s),
      }),
    );
    await waitFor(() => client.status === 'open');
    expect(seen).toContain('connecting');
    expect(seen).toContain('open');
  });
});

describe('SSEClient — reconnect & replay', () => {
  it('reconnects after the server closes the stream and replays Last-Event-ID via header', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => connections.length === 1 && client.status === 'open');

    connections[0]!.push('id: 7\ndata: a\n\n');
    await waitFor(() => client.lastEventIdValue === '7');
    connections[0]!.close();

    await waitFor(() => connections.length === 2);
    expect(connections[1]!.headers.get('Last-Event-ID')).toBe('7');
  });

  it('replays Last-Event-ID as a query parameter when configured', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        lastEventId: { header: false, param: 'lastEventId' },
      }),
    );
    await waitFor(() => client.status === 'open');
    connections[0]!.push('id: 42\ndata: a\n\n');
    await waitFor(() => client.lastEventIdValue === '42');
    connections[0]!.close();

    await waitFor(() => connections.length === 2);
    expect(connections[1]!.url).toContain('lastEventId=42');
    expect(connections[1]!.headers.get('Last-Event-ID')).toBeNull();
  });

  it('forces an immediate reconnect via reconnect()', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => connections.length === 1 && client.status === 'open');
    client.reconnect();
    await waitFor(() => connections.length === 2 && client.status === 'open');
  });
});

describe('SSEClient — HTTP outcomes', () => {
  it('retries on 5xx then succeeds', async () => {
    const { fetchImpl, connections } = createServer((n) => (n === 0 ? { status: 503 } : {}));
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        onError: (e) => errors.push(e),
      }),
    );
    await waitFor(() => connections.length === 2 && client.status === 'open');
    expect(errors[0]?.message).toContain('503');
    expect(errors[0]?.fatal).toBe(false);
  });

  it('stops without reconnecting on a 4xx', async () => {
    const { fetchImpl, connections } = createServer(() => ({ status: 404 }));
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        onError: (e) => errors.push(e),
      }),
    );
    await waitFor(() => client.status === 'closed');
    expect(connections.length).toBe(1);
    expect(errors[0]?.fatal).toBe(true);
  });

  it('stops on 204 No Content', async () => {
    const { fetchImpl, connections } = createServer(() => ({ status: 204 }));
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'closed');
    expect(connections.length).toBe(1);
  });

  it('treats a wrong content-type as fatal', async () => {
    const { fetchImpl } = createServer(() => ({ contentType: 'text/plain' }));
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        onError: (e) => errors.push(e),
      }),
    );
    await waitFor(() => client.status === 'closed');
    expect(errors[0]?.message).toContain('text/event-stream');
    expect(errors[0]?.fatal).toBe(true);
  });
});

describe('SSEClient — watchdog & close', () => {
  it('forces a reconnect when no data arrives within idleTimeoutMs', async () => {
    const { fetchImpl, connections } = createServer();
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 40,
        onError: (e) => errors.push(e),
      }),
    );
    await waitFor(() => connections.length === 1 && client.status === 'open');
    // Push nothing — the watchdog must fire and trigger a reconnect.
    await waitFor(() => connections.length === 2);
    expect(errors.some((e) => e.message.includes('Idle timeout'))).toBe(true);
  });

  it('close() stops the client and prevents further reconnects', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');
    client.close();
    expect(client.status).toBe('closed');

    connections[0]!.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(connections.length).toBe(1);
  });
});

describe('SSEClient — validation', () => {
  it('transforms payloads with a parse function and drops invalid ones', async () => {
    const parse = (raw: string): number => {
      const n = Number(raw);
      if (Number.isNaN(n)) throw new Error('not a number');
      return n;
    };
    const { fetchImpl, connections } = createServer();
    const data: number[] = [];
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient<{ message: number }>(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        parse,
        onError: (e) => errors.push(e),
      }),
    );
    client.on('message', (e) => data.push(e.data));

    await waitFor(() => client.status === 'open');
    connections[0]!.push('data: 42\n\n');
    await waitFor(() => data.length === 1);
    expect(data[0]).toBe(42);

    connections[0]!.push('data: nope\n\n');
    await waitFor(() => errors.length === 1);
    expect(data).toHaveLength(1); // invalid payload dropped, connection intact
    expect(client.status).toBe('open');
    expect(errors[0]?.message).toContain('validation failed');
  });

  it('validates with a Standard Schema and JSON-parses the payload', async () => {
    const schema: StandardSchemaV1<{ n: number }> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value) =>
          typeof value === 'object' &&
          value !== null &&
          typeof (value as { n: unknown }).n === 'number'
            ? { value: value as { n: number } }
            : { issues: [{ message: 'expected { n: number }' }] },
      },
    };
    const { fetchImpl, connections } = createServer();
    const data: { n: number }[] = [];
    const errors: SSEError[] = [];
    const client = track(
      new SSEClient<{ message: { n: number } }>(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        parse: schema,
        onError: (e) => errors.push(e),
      }),
    );
    client.on('message', (e) => data.push(e.data));

    await waitFor(() => client.status === 'open');
    connections[0]!.push('data: {"n":5}\n\n');
    await waitFor(() => data.length === 1);
    expect(data[0]).toEqual({ n: 5 });

    connections[0]!.push('data: {"n":"bad"}\n\n');
    await waitFor(() => errors.length === 1);
    expect(data).toHaveLength(1);
  });
});

describe('SSEClient — async iteration', () => {
  it('yields events and ends when the client closes', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');

    const iterator = client[Symbol.asyncIterator]();
    connections[0]!.push('data: one\n\n');
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect((first.value as SSEEvent<unknown>).data).toBe('one');

    client.close();
    const end = await iterator.next();
    expect(end.done).toBe(true);
  });

  it('return() detaches the iterator so later events are not queued for it', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');
    const iterator = client[Symbol.asyncIterator]();
    const ended = await iterator.return!();
    expect(ended.done).toBe(true);

    connections[0]!.push('data: ignored\n\n');
    const next = await iterator.next();
    expect(next.done).toBe(true);
  });

  it('iterating an already-closed client ends immediately', async () => {
    const { fetchImpl } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');
    client.close();
    const result = await client[Symbol.asyncIterator]().next();
    expect(result.done).toBe(true);
  });
});

describe('SSEClient — subscriptions & lifecycle guards', () => {
  it('on() unsubscribe and off() both stop delivery', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    const viaReturn: unknown[] = [];
    const viaOff: unknown[] = [];
    const handler = (e: SSEEvent<unknown>) => viaOff.push(e.data);
    const off = client.on('message', (e) => viaReturn.push(e.data));
    client.on('message', handler);

    await waitFor(() => client.status === 'open');
    off();
    client.off('message', handler);
    connections[0]!.push('data: x\n\n');
    await new Promise((r) => setTimeout(r, 30));

    expect(viaReturn).toHaveLength(0);
    expect(viaOff).toHaveLength(0);
  });

  it('onOpen / onError / onStatusChange return working unsubscribes', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    const opens: Response[] = [];
    const statuses: string[] = [];
    const offOpen = client.onOpen((r) => opens.push(r));
    const offStatus = client.onStatusChange((s) => statuses.push(s));
    const offError = client.onError(() => {});

    await waitFor(() => client.status === 'open');
    expect(opens.length).toBe(1);
    expect(statuses).toContain('open');

    offOpen();
    offStatus();
    offError();
    const before = opens.length;
    connections[0]!.close();
    await waitFor(() => connections.length === 2);
    // After unsubscribing, the second open must not be recorded.
    expect(opens.length).toBe(before);
  });

  it('reconnect() is a no-op after close()', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');
    client.close();
    client.reconnect();
    await new Promise((r) => setTimeout(r, 30));
    expect(connections.length).toBe(1);
    expect(client.status).toBe('closed');
  });

  it('connect() is idempotent while already running', async () => {
    const { fetchImpl, connections } = createServer();
    const client = track(
      new SSEClient(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => client.status === 'open');
    client.connect(); // should not open a second connection
    await new Promise((r) => setTimeout(r, 30));
    expect(connections.length).toBe(1);
  });
});
