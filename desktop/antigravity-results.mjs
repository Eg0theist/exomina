import { utf8Bytes, sliceUtf8Start } from './prompt-budget.mjs';
import { WORKSPACE_INLINE_BYTES } from './workspace-text-result.mjs';
import { formatShellResult } from './shell-output.mjs';

/** Google's headless CLI (agy.exe 1.5.18, tool-output-max-bytes = 10240) moves
 * any MCP tool result whose text blocks joined by '\n' exceed 10,240 UTF-8
 * bytes into a file in its own storage and hands the model only that path.
 * Exomina denies the CLI's native file tools, so the model then has nothing to
 * read. Results are shaped to stay inside the measured UTF-8 byte ceiling
 * (with a 40-byte margin), and anything cut says so with how to read the rest. */
export const ANTIGRAVITY_OFFLOAD_BYTES = 10240;
export const ANTIGRAVITY_RESULT_BUDGET = 10200, ANTIGRAVITY_PAGE = 8000;
/** Google's ACP CLI (agy.exe 1.5.19) silently drops MCP tools whose serialized
 * definition exceeds ~1,150-1,200 bytes when exposing eager direct tools. Keep
 * Antigravity tool definitions compact so core tools remain directly reachable;
 * Exomina's host still enforces every full schema constraint on execution. */
export const ANTIGRAVITY_TOOL_DEF_BUDGET = 950;
const PAGED = new Set(['browser_snapshot', 'browser_inspect']);
const STRIP_SCHEMA_KEYS = new Set(['additionalProperties', 'maxLength', 'minLength', 'minItems', 'maxItems', 'uniqueItems', 'pattern', 'minimum', 'maximum']);

const textBlocksBytes = texts => texts.reduce((sum, block) => sum + utf8Bytes(block.text), 0) + Math.max(0, texts.length - 1);
const safeCharCut = (text, index) => (index > 0 && index < text.length && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff) ? index - 1 : index;
const elementsNotice = (start, next, total) => `Elements ${start} to ${next - 1} of ${total} are shown; this connection receives up to ${ANTIGRAVITY_RESULT_BUDGET} UTF-8 bytes per result. Call browser_snapshot again with elements_offset:${next} for more, or with limit:1 to leave more room for elements.`;

const visualReviewHint = canVisualReview => canVisualReview
  ? ' For a visual review, call model_consult with this exact image_ids list and the visual question only. Exomina asks the user before sharing the image. Attribute its observations to the review.'
  : ' This turn has no authorized visual-review tool.';

function simplifySchema(node, { depth = 0, stripDescriptionsFrom = Infinity, collapseDepth = Infinity, dropLongEnums = false, preserveKeys = new Set(), keyName = '' } = {}) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(item => simplifySchema(item, { depth: depth + 1, stripDescriptionsFrom, collapseDepth, dropLongEnums, preserveKeys }));
  if (Array.isArray(node.anyOf) || Array.isArray(node.oneOf)) {
    const branches = node.anyOf || node.oneOf;
    const types = new Set(branches.map(branch => branch?.type).filter(Boolean));
    const compact = types.size === 1 ? { type: [...types][0] } : {};
    if (typeof node.description === 'string' && depth < stripDescriptionsFrom) compact.description = node.description;
    return compact;
  }
  if (depth >= collapseDepth && node.type === 'object' && node.properties) {
    return { type: 'object' };
  }
  if (depth >= collapseDepth && node.type === 'array') {
    const itemType = node.items?.type;
    return itemType && ['string', 'integer', 'number', 'boolean', 'object'].includes(itemType)
      ? { type: 'array', items: { type: itemType } }
      : { type: 'array' };
  }
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (STRIP_SCHEMA_KEYS.has(key)) {
      if (key === 'minimum' && preserveKeys.has(keyName)) out[key] = value;
      continue;
    }
    if (key === 'description' && depth >= stripDescriptionsFrom) continue;
    if (key === 'enum' && dropLongEnums && Array.isArray(value) && value.length > 8 && !['action', 'operation', 'kind'].includes(keyName)) continue;
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = simplifySchema(propSchema, {
          depth: depth + 1, stripDescriptionsFrom, collapseDepth, dropLongEnums, preserveKeys, keyName: propName,
        });
      }
      out.properties = props;
    } else if (key === 'items' && value && typeof value === 'object') {
      out.items = simplifySchema(value, {
        depth: depth + 1, stripDescriptionsFrom, collapseDepth, dropLongEnums, preserveKeys, keyName,
      });
    } else {
      out[key] = value;
    }
  }
  return out;
}

function fitDescriptionBytes(baseTool, description, suffix, maxBytes) {
  const full = suffix && !description.includes(suffix.trim()) ? `${description}${description ? ' ' : ''}${suffix.trim()}`.trim() : description;
  if (utf8Bytes(JSON.stringify({ ...baseTool, description: full })) <= maxBytes) return full;
  const emptyBytes = utf8Bytes(JSON.stringify({ ...baseTool, description: '' }));
  const suffixText = suffix ? ` ${suffix.trim()}` : '';
  const tail = `…${suffixText}`;
  const room = Math.max(0, maxBytes - emptyBytes - utf8Bytes(tail) - 8);
  if (room <= 0) {
    const shortSuffix = suffix ? suffix.trim() : '';
    return shortSuffix && utf8Bytes(JSON.stringify({ ...baseTool, description: shortSuffix })) <= maxBytes ? shortSuffix : '';
  }
  let cut = sliceUtf8Start(description, room).trimEnd();
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > Math.floor(cut.length * 0.6)) cut = cut.slice(0, lastSpace).trimEnd();
  let result = `${cut}${tail}`;
  while (cut.length > 0 && utf8Bytes(JSON.stringify({ ...baseTool, description: result })) > maxBytes) {
    cut = cut.slice(0, -4).trimEnd();
    result = `${cut}${tail}`;
  }
  if (utf8Bytes(JSON.stringify({ ...baseTool, description: result })) <= maxBytes) return result;
  const shortSuffix = suffix ? suffix.trim() : '';
  return shortSuffix && utf8Bytes(JSON.stringify({ ...baseTool, description: shortSuffix })) <= maxBytes ? shortSuffix : '';
}

export function compactAntigravityDefinition(tool, { maxBytes = ANTIGRAVITY_TOOL_DEF_BUDGET, preserveKeys = [], requiredHint = '' } = {}) {
  if (!tool || typeof tool !== 'object') return tool;
  if (utf8Bytes(JSON.stringify(tool)) <= maxBytes) return tool;
  const keep = new Set(preserveKeys);
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' };
  const stages = [
    { stripDescriptionsFrom: Infinity, collapseDepth: Infinity, dropLongEnums: false },
    { stripDescriptionsFrom: 2, collapseDepth: Infinity, dropLongEnums: false },
    { stripDescriptionsFrom: 1, collapseDepth: Infinity, dropLongEnums: false },
    { stripDescriptionsFrom: 1, collapseDepth: 2, dropLongEnums: false },
    { stripDescriptionsFrom: 1, collapseDepth: 1, dropLongEnums: false },
    { stripDescriptionsFrom: 1, collapseDepth: 1, dropLongEnums: true },
  ];
  let best = { ...tool, inputSchema: schema };
  for (const stage of stages) {
    best = { ...tool, inputSchema: simplifySchema(schema, { ...stage, preserveKeys: keep }) };
    if (utf8Bytes(JSON.stringify(best)) <= maxBytes) return best;
  }
  const suffix = requiredHint || 'Full schema: tool_details.';
  const description = fitDescriptionBytes(best, String(best.description || ''), suffix, maxBytes);
  best = { ...best, description };
  if (utf8Bytes(JSON.stringify(best)) <= maxBytes) return best;
  // Last resort: drop any remaining long enum lists while preserving top-level parameter names.
  const minimalProps = {};
  for (const [propName, propSchema] of Object.entries(best.inputSchema?.properties || {})) {
    const type = propSchema?.type;
    minimalProps[propName] = keep.has(propName) && propSchema?.minimum !== undefined
      ? { ...(type ? { type } : {}), minimum: propSchema.minimum }
      : (type ? { type } : {});
  }
  const minimalSchema = { type: 'object', properties: minimalProps, ...(best.inputSchema?.required ? { required: best.inputSchema.required } : {}) };
  const minimal = { ...best, inputSchema: minimalSchema };
  return { ...minimal, description: fitDescriptionBytes(minimal, String(tool.description || ''), suffix, maxBytes) };
}

/** Tool descriptions for this connection name the smaller page size and stay within the eager CLI budget. */
export function fitAntigravityDefinition(tool) {
  if (!tool || typeof tool !== 'object') return tool;
  if (tool.name === 'browser_inspect') {
    const hint = `Inline limit ${ANTIGRAVITY_RESULT_BUDGET}B (${ANTIGRAVITY_PAGE} chars/page, continue with nextOffset). operation=image saves image_ids for approved visual review via model_consult.`;
    const described = { ...tool, description: `${tool.description || ''} ${hint}`.trim() };
    return compactAntigravityDefinition(described, { requiredHint: hint });
  }
  if (tool.name === 'browser_snapshot') {
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' };
    const hint = `Inline limit ${ANTIGRAVITY_RESULT_BUDGET}B (${ANTIGRAVITY_PAGE} chars/page, nextOffset); screenshots default off. Use include_elements:false for text-only, include_screenshot:true for saved image_ids (model_consult), or elements_offset for more elements.`;
    const described = {
      ...tool,
      description: `${tool.description || ''} ${hint}`.trim(),
      inputSchema: { ...schema, properties: { ...(schema.properties || {}), elements_offset: { type: 'integer', minimum: 0 } } },
    };
    return compactAntigravityDefinition(described, { preserveKeys: ['elements_offset'], requiredHint: hint });
  }
  if (tool.name === 'workspace_read') {
    const hint = 'For text, continue with nextOffset as offset, nextStartLine as startLine, '
      + 'or nextRow as table.fromRow. Recover omitted JSON values using '
      + 'offset:start and limit:end-start. ZIP cursors nextEntry and nextOffset go in '
      + 'zip.fromEntry and zip.offset. SQLite cursors nextObject and nextRow go in '
      + 'sqlite.fromObject and sqlite.fromRow. Pin sha256 as expectedSha256.';
    const description = 'Read an approved workspace file (8 MiB text/SQLite, 32 MiB ZIP32). '
      + 'Use one mode: UTF-16 offsets, line ranges, find, json:{pointers}, '
      + 'table:{delimiter,...}, zip:{...}, sqlite:{...}. ' + hint;
    return compactAntigravityDefinition({...tool, description}, {requiredHint: hint});
  }
  return compactAntigravityDefinition(tool);
}

/** Arguments sent to the host tool, and what this connection asked for besides. */
export function fitAntigravityCall(tool, args) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : args;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { args: input, elementsOffset: 0, requestedScreenshot: false };
  let elementsOffset = 0, requestedScreenshot = false;
  if (tool?.name === 'browser_snapshot') {
    if (input.elements_offset !== undefined) {
      if (!Number.isSafeInteger(input.elements_offset) || input.elements_offset < 0) throw new Error('elements_offset must be a non-negative integer.');
      elementsOffset = input.elements_offset; delete input.elements_offset;
    }
    // Routine text reads skip screenshots; an explicit include_screenshot:true saves an asset for approved visual review.
    if (input.include_screenshot === true) requestedScreenshot = true;
    else if (input.include_screenshot === undefined) input.include_screenshot = false;
  }
  if (tool?.name === 'workspace_list') {
    const maximum = tool.inputSchema?.properties?.maxBytes?.maximum;
    const {maxBytes = maximum} = input;
    if (Number.isSafeInteger(maxBytes) && maxBytes <= maximum) {
      input.maxBytes = Math.min(maxBytes, ANTIGRAVITY_RESULT_BUDGET);
    }
  }
  if (tool?.name === 'workspace_read' || tool?.name === 'workspace_shell') {
    Object.defineProperty(input, WORKSPACE_INLINE_BYTES, {value: ANTIGRAVITY_RESULT_BUDGET});
  }
  const limit = tool?.inputSchema?.properties?.limit;
  const characterPaged = limit && Number(limit.maximum) >= ANTIGRAVITY_PAGE;
  if (PAGED.has(tool?.name) && input.limit === undefined) input.limit = ANTIGRAVITY_PAGE;
  else if ((characterPaged || PAGED.has(tool?.name)) && Number.isInteger(input.limit) && input.limit > ANTIGRAVITY_PAGE) input.limit = ANTIGRAVITY_PAGE;
  return { args: input, elementsOffset, requestedScreenshot };
}

function trimSnapshotText(rest, budget) {
  if (typeof rest.text !== 'string' || !rest.text.length) return false;
  const fullText = rest.text;
  const baseOffset = Number.isSafeInteger(rest.textOffset) ? rest.textOffset : 0;
  const emptyCandidate = { ...rest, text: '', nextOffset: baseOffset, textTruncated: true };
  if (utf8Bytes(JSON.stringify(emptyCandidate)) > budget) return false;
  let lo = 0, hi = fullText.length;
  while (lo < hi) {
    const rawMid = Math.floor((lo + hi + 1) / 2);
    const mid = safeCharCut(fullText, rawMid);
    const probe = mid > lo ? mid : Math.min(hi, rawMid + 1);
    const candidate = { ...rest, text: fullText.slice(0, probe), nextOffset: baseOffset + probe, textTruncated: true };
    if (utf8Bytes(JSON.stringify(candidate)) <= budget) lo = probe;
    else hi = Math.min(rawMid - 1, probe - 1);
  }
  rest.text = fullText.slice(0, lo);
  rest.nextOffset = baseOffset + lo;
  rest.textTruncated = true;
  return true;
}

function fitSnapshot(text, elementsOffset, { requestedScreenshot = false, visualAsset = null, visualFilePath = null, canVisualReview = false } = {}) {
  let page;
  try { page = JSON.parse(text); } catch { return null; }
  if (!page || typeof page !== 'object' || !Array.isArray(page.elements)) return null;
  let mutated = false;
  if (visualFilePath) {
    page = { ...page, screenshot: {
      available: true,
      pixelsDelivered: false,
      visualFilePath,
      ...(visualAsset?.id ? { image_ids: [visualAsset.id] } : {}),
      ...(visualAsset?.mimeType ? { mimeType: visualAsset.mimeType } : {}),
      message: 'The browser screenshot is staged at visualFilePath for this turn. Call read_file on visualFilePath to inspect the actual pixels directly (do not link to this temporary path in your reply).',
    } };
    mutated = true;
  } else if (visualAsset?.id) {
    page = { ...page, screenshot: {
      available: true,
      pixelsDelivered: false,
      image_ids: [visualAsset.id],
      ...(visualAsset.mimeType ? { mimeType: visualAsset.mimeType } : {}),
      message: 'The browser screenshot was saved in Exomina. This headless connection offloads inline image pixels to an inaccessible local file. No pixels were delivered.' + visualReviewHint(canVisualReview),
    } };
    mutated = true;
  } else if (requestedScreenshot && page.screenshot?.available) {
    page = { ...page, screenshot: { available: false, pixelsDelivered: false, reason: 'The browser screenshot could not be saved for visual review on this connection.' } };
    mutated = true;
  }
  const serialized = mutated ? JSON.stringify(page) : text;
  const all = page.elements, total = all.length, start = Math.min(elementsOffset, total);
  if (!start && utf8Bytes(serialized) <= ANTIGRAVITY_RESULT_BUDGET) return serialized;
  const rest = { ...page, elements: [], elementsTotal: total, elementsOffset: start, elementsNextOffset: null };
  const buildWithElements = kept => {
    const out = { ...rest, elements: kept };
    const next = start + kept.length;
    if (next < total) {
      out.elementsNextOffset = next;
      out.elementsNotice = elementsNotice(start, next, total);
    }
    return JSON.stringify(out);
  };
  if (utf8Bytes(buildWithElements([])) > ANTIGRAVITY_RESULT_BUDGET) {
    const emptyShell = start < total
      ? { ...rest, elementsNextOffset: start, elementsNotice: elementsNotice(start, start, total) }
      : { ...rest };
    if (trimSnapshotText(emptyShell, ANTIGRAVITY_RESULT_BUDGET)) {
      rest.text = emptyShell.text;
      rest.nextOffset = emptyShell.nextOffset;
      rest.textTruncated = emptyShell.textTruncated;
    }
  }
  const kept = [];
  const worstNoticeBytes = start < total
    ? utf8Bytes(JSON.stringify({ elementsNextOffset: total, elementsNotice: elementsNotice(start, total, total) })) - 2 + 1
    : 0;
  let size = utf8Bytes(JSON.stringify(rest)) + worstNoticeBytes;
  for (let index = start; index < total; index++) {
    const cost = utf8Bytes(JSON.stringify(all[index])) + (kept.length ? 1 : 0);
    if (size + cost > ANTIGRAVITY_RESULT_BUDGET) break;
    kept.push(all[index]); size += cost;
  }
  let output = buildWithElements(kept);
  while (kept.length && utf8Bytes(output) > ANTIGRAVITY_RESULT_BUDGET) {
    kept.pop();
    output = buildWithElements(kept);
  }
  return output;
}

/** Keeps a result inside what this connection delivers inline (UTF-8 bytes). */
export function fitAntigravityResult(name, result, { elementsOffset = 0, requestedScreenshot = false, visualAsset = null, visualFilePath = null, canVisualReview = false } = {}) {
  if (!result || !Array.isArray(result.content)) return result;
  let current = result;
  const texts = current.content.filter(block => block?.type === 'text' && typeof block.text === 'string');
  if (name === 'browser_snapshot' && texts.length) {
    const fitted = fitSnapshot(texts[0].text, elementsOffset, { requestedScreenshot, visualAsset, visualFilePath, canVisualReview });
    if (fitted !== null) {
      const next = { ...current, content: current.content.filter(block => block?.type !== 'image').map(block => block === texts[0] ? { ...block, text: fitted } : block) };
      const nextTexts = next.content.filter(block => block?.type === 'text' && typeof block.text === 'string');
      if (textBlocksBytes(nextTexts) <= ANTIGRAVITY_RESULT_BUDGET) return next;
      current = next;
    }
  }
  if (name === 'browser_inspect' && !current.isError && current.content.some(block => block?.type === 'image')) {
    let meta = {};
    if (texts.length) { try { const parsed = JSON.parse(texts[0].text); if (parsed && typeof parsed === 'object') meta = parsed; } catch {} }
    if (visualFilePath) {
      return { ...current, content: [{ type: 'text', text: JSON.stringify({
        ...meta,
        pixelsDelivered: false,
        visualFilePath,
        ...(visualAsset?.id ? { image_ids: [visualAsset.id] } : {}),
        ...(visualAsset?.mimeType ? { mimeType: visualAsset.mimeType } : {}),
        message: 'The loaded page image is staged at visualFilePath for this turn. Call read_file on visualFilePath to inspect the actual pixels directly (do not link to this temporary path in your reply).',
      }) }] };
    }
    if (visualAsset?.id) {
      return { ...current, content: [{ type: 'text', text: JSON.stringify({
        ...meta,
        pixelsDelivered: false,
        image_ids: [visualAsset.id],
        ...(visualAsset.mimeType ? { mimeType: visualAsset.mimeType } : {}),
        message: 'The loaded page image was saved in Exomina. This headless connection offloads inline image pixels to an inaccessible local file. No pixels were delivered.' + visualReviewHint(canVisualReview),
      }) }] };
    }
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({
      ...meta,
      pixelsDelivered: false,
      message: 'The loaded page image could not be saved for visual review on this connection.',
    }) }] };
  }
  if ((name === 'desktop_screenshot' || name === 'desktop_live_observe') && visualFilePath && !current.isError && current.content.some(block => block?.type === 'image')) {
    let meta = {};
    if (texts.length) { try { const parsed = JSON.parse(texts[0].text); if (parsed && typeof parsed === 'object') meta = parsed; } catch {} }
    return { ...current, content: [{ type: 'text', text: JSON.stringify({
      ...meta,
      pixelsDelivered: false,
      visualFilePath,
      message: 'The desktop screenshot is staged at visualFilePath for this turn. Call read_file on visualFilePath to inspect the actual pixels directly (do not link to this temporary path in your reply).',
    }) }] };
  }
  if (name === 'workspace_shell' && texts.length === 1 && textBlocksBytes(texts) > ANTIGRAVITY_RESULT_BUDGET) {
    try {
      const parsed = JSON.parse(texts[0].text);
      if (parsed && typeof parsed === 'object' && typeof parsed.output === 'string' && 'exitCode' in parsed) {
        const compacted = formatShellResult(parsed, {
          inlineBytes: ANTIGRAVITY_RESULT_BUDGET,
          outputLogPath: typeof parsed.outputLogPath === 'string' ? parsed.outputLogPath : null,
        });
        const compactedText = JSON.stringify(compacted);
        if (utf8Bytes(compactedText) <= ANTIGRAVITY_RESULT_BUDGET) {
          return { ...current, content: current.content.map(block => block === texts[0] ? { ...block, text: compactedText } : block) };
        }
      }
    } catch { /* Non-JSON shell result falls through to generic text limiter. */ }
  }
  const activeTexts = current.content.filter(block => block?.type === 'text' && typeof block.text === 'string');
  const bytes = textBlocksBytes(activeTexts);
  if (bytes <= ANTIGRAVITY_RESULT_BUDGET) return current;
  const chars = activeTexts.reduce((sum, block) => sum + block.text.length, 0);
  const notice = `[Exomina: this result was ${chars} characters. This connection receives up to ${ANTIGRAVITY_RESULT_BUDGET} UTF-8 bytes at once (${bytes} UTF-8 bytes returned), so it stops early below. To read the rest, ask for less at a time: use this tool's offset and limit (limit ${ANTIGRAVITY_PAGE} or lower) or a narrower request.]\n`;
  let room = Math.max(0, ANTIGRAVITY_RESULT_BUDGET - utf8Bytes(notice));
  let emittedText = 0;
  const content = [];
  for (const block of current.content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') { content.push(block); continue; }
    if (emittedText === 0) {
      const part = sliceUtf8Start(block.text, room);
      room -= utf8Bytes(part);
      content.push({ ...block, text: notice + part });
      emittedText++;
    } else if (room > 1) {
      const part = sliceUtf8Start(block.text, room - 1);
      if (part) {
        room -= 1 + utf8Bytes(part);
        content.push({ ...block, text: part });
        emittedText++;
      }
    }
  }
  return { ...current, content };
}
