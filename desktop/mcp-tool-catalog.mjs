/** Complete local MCP catalogs or explicit failure. No invocation or authorization.
 * Bounds include empty pages and ignored response metadata. A received page has
 * already passed the stdio transport's separate response-size limit.
 */
export const MCP_CATALOG_LIMITS = Object.freeze({
  pages:20, tools:500, bytes:2000000, cursorUnits:4096, timeoutMs:30000,
});
const expired = () => Error('MCP tool discovery timed out. No complete catalog was returned.');
const tooManyPages = () => Error('MCP tool discovery exceeds 20 pages. No complete catalog was returned.');

/** request is the ordinary JSON-RPC request function; now is monotonic and
 * injectable for deterministic timing checks. Cursors are opaque, even "".
 * Only absence (undefined in the parsed result) marks the final page.
 */
export async function collectMcpToolCatalog(request, {now=()=>performance.now()}={}) {
  const deadline = now() + MCP_CATALOG_LIMITS.timeoutMs;
  const found = [], cursors = new Set();
  let params = {}, bytes = 0;
  for (let page=1; page<=MCP_CATALOG_LIMITS.pages; page++) {
    const remaining = deadline - now();
    if (remaining<=0) throw expired();
    const response = await request('tools/list', params, Math.ceil(remaining));
    if (now()>=deadline) throw expired();
    if (!response || typeof response!=='object' || Array.isArray(response) || !Array.isArray(response.tools))
      throw Error('MCP server returned an invalid tool list.');
    bytes += Buffer.byteLength(JSON.stringify(response), 'utf8');
    if (bytes>MCP_CATALOG_LIMITS.bytes)
      throw Error('MCP tool discovery exceeds 2,000,000 UTF-8 result bytes. No complete catalog was returned.');
    if (found.length+response.tools.length>MCP_CATALOG_LIMITS.tools)
      throw Error('MCP server exposes too many tools (maximum 500 tools).');
    const cursor = response.nextCursor;
    if (cursor!==undefined) {
      if (typeof cursor!=='string' || cursor.length>MCP_CATALOG_LIMITS.cursorUnits)
        throw Error('MCP tool discovery returned an invalid cursor.');
      if (cursors.has(cursor)) throw Error('MCP tool pagination repeated a cursor.');
      cursors.add(cursor);
      if (page===MCP_CATALOG_LIMITS.pages) throw tooManyPages();
    }
    if (now()>=deadline) throw expired();
    found.push(...response.tools);
    if (cursor===undefined) return found;
    params = {cursor};
  }
  throw tooManyPages();
}
