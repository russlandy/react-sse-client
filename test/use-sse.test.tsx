// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { SSEProvider, useSSE, useSSEChannel, useSSEClient } from '../react/index.js';
import { createServer } from './helpers/mock-server.js';

const URL_SSE = 'http://example.test/sse';
const fastBackoff = { initialMs: 10, maxMs: 40, jitter: false } as const;

describe('useSSE', () => {
  it('connects, exposes status, and surfaces event data', async () => {
    const { fetchImpl, connections } = createServer();
    const { result } = renderHook(() =>
      useSSE<string>(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );

    await waitFor(() => expect(result.current.status).toBe('open'));
    act(() => connections[0]!.push('id: 3\ndata: hi\n\n'));
    await waitFor(() => expect(result.current.data).toBe('hi'));
    expect(result.current.lastEventId).toBe('3');
  });

  it('tracks a custom event type', async () => {
    const { fetchImpl, connections } = createServer();
    const { result } = renderHook(() =>
      useSSE<string>(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        event: 'price',
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('open'));
    act(() => connections[0]!.push('event: price\ndata: 9.99\n\n'));
    await waitFor(() => expect(result.current.data).toBe('9.99'));
  });

  it('closes the connection on unmount', async () => {
    const { fetchImpl, connections } = createServer();
    const { result, unmount } = renderHook(() =>
      useSSE(URL_SSE, { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 }),
    );
    await waitFor(() => expect(result.current.status).toBe('open'));
    const signal = connections[0]!.signal;
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('does not connect while disabled', async () => {
    const { fetchImpl, connections } = createServer();
    const { result } = renderHook(() =>
      useSSE(URL_SSE, {
        fetch: fetchImpl,
        backoff: fastBackoff,
        idleTimeoutMs: 0,
        enabled: false,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(connections.length).toBe(0);
    expect(result.current.status).toBe('idle');
  });
});

describe('SSEProvider / useSSEChannel', () => {
  it('shares one connection across consumers', async () => {
    const { fetchImpl, connections } = createServer();

    function Consumer({ label }: { label: string }) {
      const { data, status } = useSSEChannel<string>('tick');
      return createElement('div', { 'data-testid': label }, `${status}:${data ?? '-'}`);
    }

    render(
      createElement(SSEProvider, {
        url: URL_SSE,
        options: { fetch: fetchImpl, backoff: fastBackoff, idleTimeoutMs: 0 },
        children: [
          createElement(Consumer, { key: 'a', label: 'a' }),
          createElement(Consumer, { key: 'b', label: 'b' }),
        ],
      }),
    );

    await waitFor(() => expect(connections.length).toBe(1));
    act(() => connections[0]!.push('event: tick\ndata: 42\n\n'));

    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('open:42'));
    expect(screen.getByTestId('b').textContent).toBe('open:42');
  });

  it('useSSEClient throws outside a provider', () => {
    function Bad() {
      useSSEClient();
      return null;
    }
    expect(() => render(createElement(Bad))).toThrow(/within an <SSEProvider>/);
  });
});
