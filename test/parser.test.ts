import { describe, expect, it, vi } from 'vitest';
import { LineDecoder } from '../src/parser/line-decoder.js';
import { EventStreamParser, type SSEMessage } from '../src/parser/event-stream-parser.js';

describe('LineDecoder', () => {
  it('splits on LF', () => {
    const d = new LineDecoder();
    expect(d.decode('a\nb\nc\n')).toEqual(['a', 'b', 'c']);
  });

  it('splits on CR', () => {
    const d = new LineDecoder();
    // A trailing lone CR is ambiguous (it may still become CRLF), so it is
    // deferred rather than emitted.
    expect(d.decode('a\rb\rc\r')).toEqual(['a', 'b']);
    // A following non-LF char proves the deferred CR was a lone terminator.
    expect(d.decode('d\n')).toEqual(['c', 'd']);
  });

  it('splits on CRLF', () => {
    const d = new LineDecoder();
    expect(d.decode('a\r\nb\r\nc\r\n')).toEqual(['a', 'b', 'c']);
  });

  it('handles a blank line (empty string) for each terminator', () => {
    expect(new LineDecoder().decode('a\n\nb\n')).toEqual(['a', '', 'b']);
    // In the CR stream the trailing lone CR after 'b' is deferred.
    expect(new LineDecoder().decode('a\r\rb\r')).toEqual(['a', '']);
    expect(new LineDecoder().decode('a\r\n\r\nb\r\n')).toEqual(['a', '', 'b']);
  });

  it('buffers an unterminated trailing line', () => {
    const d = new LineDecoder();
    expect(d.decode('a\nb')).toEqual(['a']);
    expect(d.decode('c\n')).toEqual(['bc']);
  });

  it('reassembles a line split across chunks', () => {
    const d = new LineDecoder();
    expect(d.decode('hel')).toEqual([]);
    expect(d.decode('lo wor')).toEqual([]);
    expect(d.decode('ld\n')).toEqual(['hello world']);
  });

  it('handles a CRLF terminator split across the chunk boundary', () => {
    const d = new LineDecoder();
    // The CR arrives at the end of one chunk, the LF at the start of the next.
    expect(d.decode('line\r')).toEqual([]);
    expect(d.decode('\nnext\n')).toEqual(['line', 'next']);
  });

  it('treats a lone CR followed by a non-LF char as its own terminator', () => {
    const d = new LineDecoder();
    expect(d.decode('a\r')).toEqual([]); // deferred: could still become CRLF
    expect(d.decode('b\n')).toEqual(['a', 'b']); // 'b' proves the CR was lone
  });

  it('flush returns buffered remainder', () => {
    const d = new LineDecoder();
    d.decode('partial');
    expect(d.flush()).toBe('partial');
    expect(d.flush()).toBe('');
  });
});

/** Collects dispatched events and retry values from a fresh parser. */
function collect() {
  const events: SSEMessage[] = [];
  const retries: number[] = [];
  const parser = new EventStreamParser({
    onEvent: (e) => events.push(e),
    onRetry: (ms) => retries.push(ms),
  });
  return { parser, events, retries };
}

describe('EventStreamParser', () => {
  it('parses a basic message with default event type', () => {
    const { parser, events } = collect();
    parser.feed('data: hello\n\n');
    expect(events).toEqual([{ event: 'message', data: 'hello', lastEventId: '' }]);
  });

  it('uses the event field as the type', () => {
    const { parser, events } = collect();
    parser.feed('event: ping\ndata: 1\n\n');
    expect(events[0]).toMatchObject({ event: 'ping', data: '1' });
  });

  it('joins multi-line data with newlines', () => {
    const { parser, events } = collect();
    parser.feed('data: line one\ndata: line two\n\n');
    expect(events[0]!.data).toBe('line one\nline two');
  });

  it('strips only a single leading space after the colon', () => {
    const { parser, events } = collect();
    parser.feed('data:  two-leading-spaces\n\n');
    expect(events[0]!.data).toBe(' two-leading-spaces');
  });

  it('treats a field with no colon as an empty value', () => {
    const { parser, events } = collect();
    // `data` with no value emits one empty line.
    parser.feed('data\n\n');
    expect(events[0]!.data).toBe('');
  });

  it('ignores comment lines (keepalives)', () => {
    const { parser, events } = collect();
    parser.feed(': keepalive\ndata: real\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toBe('real');
  });

  it('does not dispatch when the data buffer is empty', () => {
    const { parser, events } = collect();
    parser.feed(': just a comment\n\n');
    parser.feed('\n\n');
    expect(events).toHaveLength(0);
  });

  it('carries the last event ID across subsequent events', () => {
    const { parser, events } = collect();
    parser.feed('id: 42\ndata: a\n\n');
    parser.feed('data: b\n\n'); // no id — should keep 42
    expect(events[0]!.lastEventId).toBe('42');
    expect(events[1]!.lastEventId).toBe('42');
    expect(parser.currentLastEventId).toBe('42');
  });

  it('updates last event ID via an id-only frame without dispatching', () => {
    const { parser, events } = collect();
    parser.feed('id: 7\n\n'); // id set, but no data → no dispatch
    expect(events).toHaveLength(0);
    expect(parser.currentLastEventId).toBe('7');
    parser.feed('data: x\n\n');
    expect(events[0]!.lastEventId).toBe('7');
  });

  it('ignores an id value containing a NULL character', () => {
    const { parser, events } = collect();
    parser.feed('id: 5\ndata: a\n\n');
    parser.feed('id: bad\0id\ndata: b\n\n');
    expect(events[1]!.lastEventId).toBe('5'); // NULL id rejected, keeps 5
  });

  it('parses a numeric retry field', () => {
    const { parser, retries } = collect();
    parser.feed('retry: 3000\n\n');
    expect(retries).toEqual([3000]);
  });

  it('ignores a non-numeric retry field', () => {
    const { parser, retries } = collect();
    parser.feed('retry: later\n\n');
    expect(retries).toEqual([]);
  });

  it('resets the event type after a blank line even with no data', () => {
    const { parser, events } = collect();
    parser.feed('event: custom\n\n'); // no data → dropped, type reset
    parser.feed('data: plain\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toBe('message');
  });

  it('reassembles a frame split across network chunks', () => {
    const { parser, events } = collect();
    const frame = 'event: chat\ndata: {"msg":"hi"}\nid: 9\n\n';
    // Feed one byte at a time — the worst-case fragmentation.
    for (const ch of frame) parser.feed(ch);
    expect(events).toEqual([{ event: 'chat', data: '{"msg":"hi"}', lastEventId: '9' }]);
  });

  it('parses events terminated by CRLF', () => {
    const { parser, events } = collect();
    parser.feed('data: a\r\ndata: b\r\n\r\n');
    expect(events[0]!.data).toBe('a\nb');
  });

  it('parses multiple events in a single feed', () => {
    const { parser, events } = collect();
    parser.feed('data: one\n\ndata: two\n\n');
    expect(events.map((e) => e.data)).toEqual(['one', 'two']);
  });

  it('does not dispatch a frame that has not yet been terminated', () => {
    const { parser, events } = collect();
    parser.feed('data: pending\n'); // no blank line yet
    expect(events).toHaveLength(0);
    parser.feed('\n');
    expect(events).toHaveLength(1);
  });

  it('invokes onRetry only when a handler is provided', () => {
    const onEvent = vi.fn();
    const parser = new EventStreamParser({ onEvent });
    // No onRetry handler — must not throw.
    expect(() => parser.feed('retry: 1000\n\n')).not.toThrow();
  });
});
