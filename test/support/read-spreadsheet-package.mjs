// Independent test oracle: central-directory ZIP reader and SAX XML parser.
// Handles stored/deflated entries rather than depending on the producer's layout.
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 } from 'node:zlib';
import { Parser } from 'htmlparser2';

export function readPackage(input) {
  const bytes = Buffer.from(input), entries = new Map();
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (bytes.readUInt32LE(end) === 0x06054b50) break;
  assert.ok(end >= 0, 'ZIP has an end-of-central-directory record');
  const count = bytes.readUInt16LE(end + 10); let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    const method = bytes.readUInt16LE(at + 10), expectedCrc = bytes.readUInt32LE(at + 16);
    const compressed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameSize = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameSize), local = bytes.readUInt32LE(at + 42);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + compressed);
    assert.ok([0, 8].includes(method), 'Supported ZIP method');
    const decoded = method === 8 ? inflateRawSync(data) : data;
    assert.equal(decoded.length, size); assert.equal(crc32(decoded), expectedCrc);
    assert.ok(!entries.has(name), 'No duplicate package paths'); entries.set(name, decoded.toString('utf8'));
    at += 46 + nameSize + extra + comment;
  }
  return entries;
}
export function xmlTree(source) {
  assert.equal(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFE\uFFFF]/u.test(source), false, 'No XML-invalid literal code points');
  const root = { name: '#document', attributes: {}, children: [] }, stack = [root];
  const parser = new Parser({
    onopentag(name, attributes) { const node = { name, attributes, children: [], text: '' }; stack.at(-1).children.push(node); stack.push(node); },
    ontext(value) { stack.at(-1).text += value; },
    onclosetag(name) { assert.equal(stack.at(-1).name, name); stack.pop(); },
    onerror(error) { throw error; },
  }, { xmlMode: true, decodeEntities: true });
  parser.end(source.replace(/\r\n?/g, '\n')); assert.equal(stack.length, 1);
  return root;
}
export function descendants(node, name) { return node.children.flatMap(child => [...(child.name === name ? [child] : []), ...descendants(child, name)]); }
// One pass is significant: escaping an underscore must not expose a second escape.
// The oracle walks input positions; it does not share the producer's encoder.
export function decodeSpreadsheetString(value) {
  let result = '';
  for (let i = 0; i < value.length;) {
    const piece = value.slice(i, i + 7);
    if (piece.length === 7 && piece.startsWith('_x') && piece.endsWith('_') && [...piece.slice(2, 6)].every(c => '0123456789abcdefABCDEF'.includes(c))) {
      result += String.fromCharCode(Number.parseInt(piece.slice(2, 6), 16)); i += 7;
    } else { result += value[i]; i++; }
  }
  return result;
}
export function readSpreadsheet(input) {
  const entries = readPackage(input), trees = new Map([...entries].filter(([name]) => name.endsWith('.xml') || name.endsWith('.rels')).map(([name, source]) => [name, xmlTree(source)]));
  const strings = descendants(trees.get('xl/sharedStrings.xml'), 'si').map(node => decodeSpreadsheetString(descendants(node, 't').map(text => text.text).join('')));
  const worksheets = [...trees].filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(([name, root]) => ({
    name, root, cells: new Map(descendants(root, 'c').map(cell => {
      const raw = descendants(cell, 'v')[0]?.text ?? '';
      return [cell.attributes.r, { type: cell.attributes.t, value: cell.attributes.t === 's' ? strings[Number(raw)] : raw, formulas: descendants(cell, 'f') }];
    })),
  }));
  return { entries, trees, strings, worksheets };
}
