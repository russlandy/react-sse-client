import { LineDecoder } from './line-decoder.js';

/** A dispatched Server-Sent Event, as produced by the parser. */
export interface SSEMessage {
  /** The event type — `event:` field, or `"message"` when none was given. */
  event: string;
  /** The concatenated `data:` payload, with the trailing newline removed. */
  data: string;
  /** The current last event ID (persists across events per the spec). */
  lastEventId: string;
}

export interface EventStreamParserHandlers {
  /** Called once per dispatched event (blank line with a non-empty data buffer). */
  onEvent: (message: SSEMessage) => void;
  /** Called when a valid `retry:` field is received, with the value in ms. */
  onRetry?: (retryMs: number) => void;
}

const COLON = 0x3a; // ":"
const SPACE = 0x20; // " "

/**
 * Incremental parser for the `text/event-stream` format, implementing the
 * WHATWG "interpreting an event stream" algorithm.
 *
 * Feed it decoded text chunks via {@link feed}; it owns a {@link LineDecoder}
 * internally, so chunk boundaries are handled transparently. Dispatched events
 * and retry updates are delivered through the handlers passed to the
 * constructor.
 */
export class EventStreamParser {
  private readonly lines = new LineDecoder();

  // Per-event buffers, reset after every dispatch.
  private dataBuffer = '';
  private eventType = '';

  // Connection-level state: the last event ID persists across events and is
  // only overwritten by an explicit `id:` field.
  private lastEventId: string;

  constructor(
    private readonly handlers: EventStreamParserHandlers,
    /**
     * Seeds the last event ID — used by the transport to carry the ID across a
     * reconnect so replay continues correctly with a fresh parser instance.
     */
    initialLastEventId = '',
  ) {
    this.lastEventId = initialLastEventId;
  }

  /** The current last event ID, used by the transport for reconnection replay. */
  get currentLastEventId(): string {
    return this.lastEventId;
  }

  /** Feed the next chunk of decoded text from the stream. */
  feed(chunk: string): void {
    for (const line of this.lines.decode(chunk)) {
      this.processLine(line);
    }
  }

  private processLine(line: string): void {
    // Blank line: dispatch the buffered event.
    if (line.length === 0) {
      this.dispatch();
      return;
    }

    // Line starting with a colon is a comment (e.g. `: keepalive`) — ignore it.
    if (line.charCodeAt(0) === COLON) return;

    const colon = line.indexOf(':');
    let field: string;
    let value: string;

    if (colon === -1) {
      // A non-empty line with no colon is a field with an empty value.
      field = line;
      value = '';
    } else {
      field = line.slice(0, colon);
      value = line.slice(colon + 1);
      // A single leading space after the colon is part of the syntax, not data.
      if (value.charCodeAt(0) === SPACE) value = value.slice(1);
    }

    this.processField(field, value);
  }

  private processField(field: string, value: string): void {
    switch (field) {
      case 'event':
        this.eventType = value;
        break;
      case 'data':
        // Every data field contributes a line; newlines are re-joined here and
        // the trailing one is trimmed at dispatch time.
        this.dataBuffer += value + '\n';
        break;
      case 'id':
        // A NULL in the value makes the whole field invalid; otherwise it sets
        // the persistent last event ID (an empty value is valid and clears it).
        if (!value.includes('\0')) this.lastEventId = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.handlers.onRetry?.(Number(value));
        break;
      default:
        // Unknown fields are ignored per the spec.
        break;
    }
  }

  private dispatch(): void {
    // A blank line with no accumulated data dispatches nothing, but the event
    // type buffer is still reset. The last event ID buffer is left intact.
    if (this.dataBuffer.length === 0) {
      this.eventType = '';
      return;
    }

    // Strip the single trailing newline added by the last data field.
    const data = this.dataBuffer.endsWith('\n') ? this.dataBuffer.slice(0, -1) : this.dataBuffer;

    this.handlers.onEvent({
      event: this.eventType || 'message',
      data,
      lastEventId: this.lastEventId,
    });

    this.dataBuffer = '';
    this.eventType = '';
  }
}
