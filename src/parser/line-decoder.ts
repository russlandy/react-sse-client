/**
 * Splits an incremental text stream into lines, honouring all three line
 * terminators allowed by the SSE spec: CRLF, CR and LF.
 *
 * The decoder is fed arbitrary chunks (as produced by the network) and returns
 * only the *complete* lines it can prove are finished. Any trailing partial
 * line is buffered until more input arrives, so a line — or even a single CRLF
 * terminator — may be split across chunk boundaries without being mis-parsed.
 *
 * Line terminators are stripped from the returned lines.
 */
export class LineDecoder {
  private buffer = '';

  /**
   * Feed the next chunk of text and receive every line completed by it.
   */
  decode(chunk: string): string[] {
    if (chunk.length === 0) return [];
    this.buffer += chunk;

    const lines: string[] = [];
    let lineStart = 0;
    let i = 0;

    while (i < this.buffer.length) {
      const ch = this.buffer.charCodeAt(i);

      if (ch === LF) {
        lines.push(this.buffer.slice(lineStart, i));
        i += 1;
        lineStart = i;
      } else if (ch === CR) {
        // A CR at the very end of the buffer is ambiguous: the next chunk may
        // begin with LF, making it a single CRLF terminator. Defer until we
        // can see the following character.
        if (i === this.buffer.length - 1) break;

        lines.push(this.buffer.slice(lineStart, i));
        // Consume the optional LF of a CRLF pair.
        i += this.buffer.charCodeAt(i + 1) === LF ? 2 : 1;
        lineStart = i;
      } else {
        i += 1;
      }
    }

    // Keep whatever is left (an unterminated line, possibly a trailing CR).
    this.buffer = this.buffer.slice(lineStart);
    return lines;
  }

  /**
   * Returns any buffered, unterminated content and clears the buffer. Callers
   * generally do not need this — SSE dispatches only on a blank line, so a
   * trailing partial line carries no complete event — but it is useful for
   * tests and for surfacing leftover bytes at end-of-stream.
   */
  flush(): string {
    const rest = this.buffer;
    this.buffer = '';
    return rest;
  }
}

const LF = 0x0a; // "\n"
const CR = 0x0d; // "\r"
