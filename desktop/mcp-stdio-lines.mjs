// The existing stdio admission bound counts decoded UTF-16 units, not bytes.
// Keep whole-delivery admission before dispatch, even when a chunk has many LFs.
export const MCP_STDIO_MAX_UNITS = 40_000_000;
export const MCP_STDIO_BLOCK_UNITS = 16_384;
export class McpStdioLimitError extends Error {
  constructor() { super('MCP response exceeded the 40 MB safety limit.'); }
}

/** LF framing only. Decoding, whitespace, JSON parsing and routing stay with
 * the client. Each new chunk is scanned once; an incomplete line is joined in
 * fixed blocks and once at completion. Tiny chunks cannot retain millions of
 * fragment references. No EOF flushing or implicit protocol recovery. */
export class McpStdioLines {
  constructor() { this.clear(); }

  clear() {
    this.blocks = [];
    this.fragments = [];
    this.fragmentUnits = 0;
    this.bufferedUnits = 0;
  }

  append(text) {
    let offset = 0;
    this.bufferedUnits += text.length;
    while (offset < text.length) {
      const end = Math.min(text.length, offset + MCP_STDIO_BLOCK_UNITS - this.fragmentUnits);
      this.fragments.push(text.slice(offset, end));
      this.fragmentUnits += end - offset;
      offset = end;
      if (this.fragmentUnits === MCP_STDIO_BLOCK_UNITS) {
        this.blocks.push(this.fragments.join(''));
        this.fragments = [];
        this.fragmentUnits = 0;
      }
    }
  }

  take() {
    if (this.fragments.length) this.blocks.push(this.fragments.join(''));
    const line = this.blocks.join('');
    this.clear(); // Release the completed frame before invoking its consumer.
    return line;
  }

  push(chunk, onLine) {
    if (this.bufferedUnits + chunk.length > MCP_STDIO_MAX_UNITS) throw new McpStdioLimitError();
    let start = 0, newline;
    while ((newline = chunk.indexOf('\n', start)) >= 0) {
      let line;
      if (this.bufferedUnits) {
        this.append(chunk.slice(start, newline));
        line = this.take();
      } else line = chunk.slice(start, newline);
      start = newline + 1;
      if (onLine(line) === false) { this.clear(); return; }
    }
    if (start < chunk.length) this.append(chunk.slice(start));
  }
}
