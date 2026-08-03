/**
 * Framework-agnostic usage of the SSE client.
 *
 * Run against any `text/event-stream` endpoint. This file is illustrative — it
 * is type-checked as part of the project but not executed.
 */
import { SSEClient } from '../src/index.js';

// Describe your event types for end-to-end type safety. The payload types are
// what `parse` produces (here: parsed JSON objects).
interface ChatEvents {
  message: { user: string; text: string };
  presence: { online: number };
}

const client = new SSEClient<ChatEvents>('https://example.com/chat/stream', {
  headers: { Authorization: 'Bearer <token>' },
  // Parse every payload as JSON. Swap in a Standard Schema (Zod/Valibot/…) to
  // also validate the shape.
  parse: (raw) => JSON.parse(raw),
  idleTimeoutMs: 30_000,
  backoff: { initialMs: 1_000, maxMs: 30_000 },
  lastEventId: { header: true },
  onOpen: () => console.log('connected'),
  onError: (error) => console.warn('sse error:', error.message),
  onStatusChange: (status) => console.log('status:', status),
});

// `e.data` is typed as ChatEvents['message'].
const offMessage = client.on('message', (e) => {
  console.log(`${e.data.user}: ${e.data.text}`, `(id=${e.lastEventId})`);
});

client.on('presence', (e) => {
  console.log(`${e.data.online} online`);
});

// Or consume every event as an async stream:
async function drain() {
  for await (const event of client) {
    console.log('event', event.event, event.data);
  }
}
void drain();

// Later:
offMessage();
client.close();
