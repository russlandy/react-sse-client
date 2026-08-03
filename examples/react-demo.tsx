/**
 * React usage: the `useSSE` hook for a single component, and
 * `SSEProvider` + `useSSEChannel` for sharing one connection across a tree.
 *
 * Type-checked as part of the project but not executed.
 */
import { createElement } from 'react';
import { SSEProvider, useSSE, useSSEChannel } from '../react/index.js';

interface Price {
  symbol: string;
  value: number;
}

// --- Single-component hook --------------------------------------------------

export function Ticker() {
  const { data, status, error, lastEventId, reconnect } = useSSE<Price>(
    'https://example.com/prices/stream',
    {
      event: 'price',
      parse: (raw) => JSON.parse(raw) as Price,
      headers: { Authorization: 'Bearer <token>' },
      idleTimeoutMs: 20_000,
    },
  );

  if (status === 'connecting') return createElement('p', null, 'Connecting…');
  if (error) {
    return createElement(
      'div',
      null,
      createElement('p', null, `Error: ${error.message}`),
      createElement('button', { onClick: reconnect }, 'Retry'),
    );
  }

  return createElement(
    'div',
    null,
    createElement('span', null, data ? `${data.symbol}: ${data.value}` : 'Waiting…'),
    createElement('small', null, ` [${status}] last id: ${lastEventId}`),
  );
}

// --- Shared connection via provider ----------------------------------------

function PriceView() {
  const { data, status } = useSSEChannel<Price>('price');
  return createElement('div', null, `${status}: ${data ? data.value : '—'}`);
}

export function Dashboard() {
  return createElement(SSEProvider, {
    url: 'https://example.com/prices/stream',
    options: { parse: (raw) => JSON.parse(raw) },
    children: [createElement(PriceView, { key: 'a' }), createElement(PriceView, { key: 'b' })],
  });
}
