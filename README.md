# react-sse-client

[![CI](https://github.com/russlandy/react-sse-client/actions/workflows/ci.yml/badge.svg)](https://github.com/russlandy/react-sse-client/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A small, **production-grade** Server-Sent Events (SSE) client for the browser
and Node, built on `fetch` + `ReadableStream` + `AbortController`. It ships a
framework-agnostic core with **zero runtime dependencies** and an optional
React hook.

- 🔤 **Spec-compliant stream parser** — CRLF/CR/LF, multi-line `data:`,
  `event:`/`id:`/`retry:`, comment keepalives, and frames split across network
  chunks.
- 🔁 **Reliable reconnect** — exponential backoff with jitter, `Last-Event-ID`
  replay, and a **smart backoff reset** that won't get pinned to the minimum
  delay on a flapping uplink.
- 🐕 **Idle watchdog** — force-reconnects half-open connections where the socket
  is alive but no data flows and `read()` would otherwise hang forever.
- 🧬 **Fully typed** — generic event maps, plus optional payload validation via
  any [Standard Schema](https://standardschema.dev) validator (Zod, Valibot,
  ArkType…) with no direct dependency.
- ⚛️ **React** — a `useSSE` hook and an `SSEProvider` for sharing one connection,
  imported from a separate entry point so the core stays React-free.

## Why not the native `EventSource`?

The built-in [`EventSource`](https://developer.mozilla.org/docs/Web/API/EventSource)
is convenient but limited in ways that matter for real apps:

| Need                                          | Native `EventSource` | `react-sse-client`            |
| --------------------------------------------- | -------------------- | ----------------------------- |
| Custom request headers (e.g. `Authorization`) | ❌ Not supported     | ✅ Any headers                |
| `POST` / request body                         | ❌ `GET` only        | ✅ Any method + body          |
| Control over reconnect / backoff              | ❌ Fixed, opaque     | ✅ Full control               |
| Detect & recover from half-open connections   | ❌                   | ✅ Idle watchdog              |
| Typed events & payload validation             | ❌                   | ✅ Generics + Standard Schema |

Because it's built on `fetch`, this client gives you the headers and the
reconnection control that token-authenticated, resilient streaming needs.

## Install

```bash
npm install react-sse-client
```

`react` is an **optional peer dependency** — you only need it if you import the
`/react` entry. The core runs anywhere `fetch` and `ReadableStream` are
available (all modern browsers and Node 18+).

## Quick start (vanilla)

```ts
import { SSEClient } from 'react-sse-client';

// Optional: describe your event types for end-to-end type safety.
interface ChatEvents {
  message: { user: string; text: string };
  presence: { online: number };
}

const client = new SSEClient<ChatEvents>('https://api.example.com/stream', {
  headers: { Authorization: `Bearer ${token}` },
  parse: (raw) => JSON.parse(raw), // payloads arrive as typed objects
  idleTimeoutMs: 30_000,
});

// `e.data` is typed as ChatEvents['message'].
client.on('message', (e) => {
  console.log(`${e.data.user}: ${e.data.text}`);
});

client.on('presence', (e) => console.log(`${e.data.online} online`));

client.onError((err) => console.warn(err.message));

// Later:
client.close();
```

### Async iteration

Every data event is also available as an async stream:

```ts
for await (const event of client) {
  console.log(event.event, event.data);
}
```

The loop ends when you call `client.close()`.

## React

### `useSSE`

```tsx
import { useSSE } from 'react-sse-client/react';

interface Price {
  symbol: string;
  value: number;
}

function Ticker() {
  const { data, status, error, lastEventId, reconnect } = useSSE<Price>(
    'https://api.example.com/prices',
    {
      event: 'price', // which event type to surface as `data` (default: "message")
      parse: (raw) => JSON.parse(raw) as Price,
      headers: { Authorization: `Bearer ${token}` },
    },
  );

  if (error) return <button onClick={reconnect}>Retry ({error.message})</button>;
  return (
    <div>
      {data?.symbol}: {data?.value} <small>[{status}]</small>
    </div>
  );
}
```

The hook connects on mount, cleans up on unmount, and re-connects when `url`,
`enabled`, or any entry of `options.deps` changes.

### `SSEProvider` — share one connection

Open a single connection and fan it out to many components:

```tsx
import { SSEProvider, useSSEChannel } from 'react-sse-client/react';

function Prices() {
  const { data, status } = useSSEChannel<Price>('price');
  return (
    <span>
      {status}: {data?.value ?? '—'}
    </span>
  );
}

function App() {
  return (
    <SSEProvider url="https://api.example.com/prices" options={{ parse: (r) => JSON.parse(r) }}>
      <Prices />
      <Prices />
    </SSEProvider>
  );
}
```

## Payload validation (Standard Schema)

Pass a plain function, or any Standard Schema validator. A schema receives
`JSON.parse(raw)` and its output becomes `e.data`; a validation failure drops
that single event (the connection stays up) and fires `onError`.

```ts
import { z } from 'zod';

const Message = z.object({ user: z.string(), text: z.string() });

const client = new SSEClient<{ message: z.infer<typeof Message> }>(url, {
  parse: Message, // Zod 3.24+, Valibot, ArkType, … all work — no dependency here
});
```

> Validation must be **synchronous**. SSE dispatch is synchronous, so an async
> schema would reorder events; Zod, Valibot and ArkType all validate
> synchronously.

## Options

| Option                                  | Type                            | Default            | Description                                                                 |
| --------------------------------------- | ------------------------------- | ------------------ | --------------------------------------------------------------------------- |
| `headers`                               | `HeadersInit`                   | —                  | Extra request headers (e.g. `Authorization`).                               |
| `withCredentials`                       | `boolean`                       | `false`            | Send cross-origin credentials (`fetch` `credentials: 'include'`).           |
| `method`                                | `string`                        | `'GET'`            | HTTP method; use `POST` for request-body SSE.                               |
| `body`                                  | `BodyInit`                      | —                  | Request body for non-`GET` methods.                                         |
| `backoff`                               | `BackoffOptions`                | see below          | Exponential-backoff tuning.                                                 |
| `idleTimeoutMs`                         | `number`                        | `45000`            | Force a reconnect after this much silence. `0` disables the watchdog.       |
| `lastEventId`                           | `{ header?, param? }`           | `{ header: true }` | Replay the id via header and/or query param.                                |
| `parse`                                 | `(raw) => T` \| Standard Schema | —                  | Validate/transform each payload.                                            |
| `stableConnectionMs`                    | `number`                        | `5000`             | How long a connection must stay open (with ≥1 event) before backoff resets. |
| `autoConnect`                           | `boolean`                       | `true`             | Connect on construction.                                                    |
| `onOpen` / `onError` / `onStatusChange` | callbacks                       | —                  | Lifecycle hooks.                                                            |
| `fetch`                                 | `typeof fetch`                  | global             | Injectable `fetch` (testing).                                               |

`BackoffOptions`: `{ initialMs = 1000, maxMs = 30000, factor = 2, jitter = true }`.

### API surface

```ts
const client = new SSEClient<TEventMap>(url, options);

client.status; // 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed'
client.lastEventIdValue; // string

client.on(type, handler); // returns an unsubscribe function
client.off(type, handler);
client.onOpen / onError / onStatusChange(handler); // return unsubscribes

client.connect();
client.reconnect(); // force an immediate reconnect, reset backoff
client.close(); // terminal; ends async iterators

for await (const e of client) {
  /* … */
}
```

## How reconnection works

These are the details that separate a toy from something you can leave running.

1. **Exponential backoff with jitter.** Delays grow `1s → 2s → 4s → 8s → 16s →
30s (cap)` by default. Full jitter (never below the initial delay) spreads
   out reconnect storms when many clients drop at once.
2. **`Last-Event-ID` replay.** The last id — including ids from `id:`-only
   frames that never dispatch an event — is carried across reconnects and sent
   back so the server can resume the stream without gaps.
3. **Smart backoff reset.** The delay counter resets to zero **only after a
   _stable_ connection** — open for at least `stableConnectionMs` **and** having
   delivered ≥1 event. A connection that opens and immediately dies never looks
   "successful", so a flapping uplink can't pin the backoff at its minimum.
4. **Idle watchdog.** A half-open TCP connection stays "established" while no
   bytes flow, and `reader.read()` hangs indefinitely. The watchdog re-arms on
   every received chunk; if `idleTimeoutMs` passes with no data, it aborts and
   reconnects.
5. **HTTP semantics.** `204 No Content` stops cleanly; `5x`/`429` retry; other
   `4xx` and a wrong `Content-Type` are fatal (no reconnect). A server `retry:`
   field updates the base delay.

## Development

```bash
npm install
npm test            # run the Vitest suite
npm run test:coverage
npm run typecheck
npm run lint
npm run build       # tsup → ESM + CJS + d.ts
```

The test suite focuses on the parser (all three line terminators, multi-line
data, keepalives, frames split byte-by-byte across chunks) and on the reconnect
machinery (backoff progression and reset, the idle watchdog, `Last-Event-ID`
replay, and HTTP outcomes) using an in-memory `ReadableStream` mock server.

## License

[MIT](./LICENSE) © Ruslan Dabysov
