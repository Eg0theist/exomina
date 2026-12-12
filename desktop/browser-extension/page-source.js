export function snapshotOptions(input = {}) {
  const { offset = 0, limit = 24000, include_screenshot = true, include_elements = true } = input;
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Snapshot offset must be a non-negative integer.');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 24000) throw Error('Snapshot limit must be between 1 and 24000 characters.');
  if (typeof include_screenshot !== 'boolean') throw Error('Snapshot include_screenshot must be true or false.');
  if (typeof include_elements !== 'boolean') throw Error('Snapshot include_elements must be true or false.');
  return { offset, limit, include_screenshot, include_elements };
}

/** Small DOM discovery heuristic, shared with the paired browser. This is not
 * the accessibility-name algorithm. Field/editor contents never supply names.
 * Keep this function self-contained: snapshotSource sends it to the page. */
export function snapshotElements(id) {
  const maxElements = 150, maxCandidates = 3000;
  const interactive = new Set('button checkbox combobox link listbox menuitem menuitemcheckbox menuitemradio option radio scrollbar searchbox slider spinbutton switch tab textbox treeitem'.split(' '));
  const knownRoles = new Set(('alert alertdialog application article banner blockquote caption cell code columnheader complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion list listitem log main marquee math menu menubar meter navigation none note paragraph presentation progressbar radiogroup region row rowgroup rowheader search separator status strong subscript suggestion superscript table tablist tabpanel term time timer toolbar tooltip tree treegrid ' + [...interactive].join(' ')).split(' '));
  const styles = new WeakMap();
  const css = element => {
    if (!styles.has(element)) styles.set(element, getComputedStyle(element));
    return styles.get(element);
  };
  const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
  let elementsTruncated = false, namesTruncated = false, remainingNameNodes = 20000;
  const summaryOf = details => details.querySelector(':scope > summary');
  const roleOf = element => {
    const raw = element.getAttribute('role') || '';
    if (raw.length > 512) namesTruncated = true;
    return raw.slice(0, 512).toLowerCase().split(/\s+/).find(role => knownRoles.has(role)) || '';
  };
  const nativeControl = element => /^(A|BUTTON|INPUT|TEXTAREA|SELECT)$/.test(element.tagName) ||
    element.tagName === 'SUMMARY' && element.parentElement?.tagName === 'DETAILS' && summaryOf(element.parentElement) === element;
  const editableRoot = element => element.isContentEditable && !element.parentElement?.isContentEditable;
  const visible = element => {
    const rect = element.getBoundingClientRect(), style = css(element);
    if (!element.getClientRects().length || rect.width <= 0 || rect.height <= 0 ||
        /^(hidden|collapse)$/.test(style.visibility)) return false;
    let depth = 0;
    for (let parent = element; parent; parent = parent.parentElement) {
      if (++depth > 128) { elementsTruncated = true; return false; }
      if (parent.hasAttribute('inert') || css(parent).display === 'none' || css(parent).contentVisibility === 'hidden') return false;
      if (parent.tagName === 'DETAILS' && !parent.open && parent !== element) {
        const summary = summaryOf(parent);
        if (!summary || !summary.contains(element)) return false;
      }
    }
    return true;
  };
  const valueRoles = new Set('textbox searchbox combobox spinbutton slider scrollbar listbox'.split(' '));
  const valueContent = element => /^(INPUT|TEXTAREA|SELECT|OPTION)$/.test(element.tagName) ||
    element.isContentEditable || valueRoles.has(roleOf(element));
  function nameOf(element) {
    let nodes = 256, chars = 2048;
    const take = value => {
      const raw = String(value || '');
      if (raw.length > chars) namesTruncated = true;
      const result = raw.slice(0, chars); chars -= result.length;
      return result;
    };
    // No reference chaining. Only the explicitly named root may bypass hidden
    // styling; unrelated hidden descendants still do not contribute.
    const content = (root, referenced = false, initialDepth = 0) => {
      const parts = [];
      const hiddenVisibility = referenced && /^(hidden|collapse)$/.test(css(root).visibility);
      function visit(node, depth) {
        if (nodes <= 0 || remainingNameNodes <= 0 || chars <= 0 || depth > 32) { namesTruncated = true; return; }
        nodes--; remainingNameNodes--;
        if (node.nodeType === 3) { parts.push(take(node.nodeValue)); return; }
        if (node.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node.tagName) || valueContent(node)) return;
        if (!(node === root && referenced)) {
          const style = css(node);
          if (node.hasAttribute('hidden') || style.display === 'none' || style.contentVisibility === 'hidden' ||
              !hiddenVisibility && /^(hidden|collapse)$/.test(style.visibility) ||
              node !== root && node.getAttribute('aria-hidden')?.toLowerCase() === 'true' || node.hasAttribute('inert')) return;
        }
        // Child controls have their own entries, not part of the parent's name.
        if (node !== root && (nativeControl(node) || interactive.has(roleOf(node)))) return;
        const label = take(node.getAttribute('aria-label'));
        if (normalize(label)) { parts.push(label); return; }
        if (node.tagName === 'IMG') { parts.push(take(node.getAttribute('alt'))); return; }
        if (node.tagName.toLowerCase() === 'svg') {
          const title = node.querySelector(':scope > title');
          if (title) { parts.push(content(title, true, depth + 1)); return; }
        }
        if (node.tagName === 'DETAILS' && !node.open) {
          const summary = summaryOf(node);
          if (summary) visit(summary, depth + 1);
          return;
        }
        for (let child = node.firstChild; child; child = child.nextSibling) {
          visit(child, depth + 1);
          if (nodes <= 0 || remainingNameNodes <= 0 || chars <= 0) { if (child.nextSibling) namesTruncated = true; break; }
        }
      }
      visit(root, initialDepth); return normalize(parts.join(' '));
    };
    const rawRefs = element.getAttribute('aria-labelledby') || '';
    if (rawRefs.length > 2048) namesTruncated = true;
    const refs = [...new Set(rawRefs.slice(0, 2048).trim().split(/\s+/).filter(Boolean))];
    if (refs.length > 16) namesTruncated = true;
    const referenced = refs.slice(0, 16).map(ref => document.getElementById(ref)).filter(Boolean);
    let name = normalize(referenced.map(ref => content(ref, true)).join(' '));
    if (!name) name = normalize(take(element.getAttribute('aria-label')));
    if (!name && element.labels) {
      const labels = Array.from(element.labels);
      if (labels.length > 16) namesTruncated = true;
      name = normalize(labels.slice(0, 16).map(label => content(label)).join(' '));
    }
    if (!name) name = content(element);
    if (!name) name = normalize(take(element.getAttribute('title')));
    if (!name) name = normalize(take(element.getAttribute('placeholder')));
    if (name.length > 120) namesTruncated = true;
    return name.slice(0, 120);
  }
  // Only live native facts that serialized HTML can lose. These are not an
  // accessibility-tree computation or ARIA declarations. Omitted state is not
  // false. Never read a field's value, defaultChecked or editor content here.
  const nativeStates = element => {
    if (element.tagName === 'INPUT' && /^(checkbox|radio)$/.test(element.type)) {
      return { checked: { value: !!element.checked, source: 'input.checked' },
        ...(element.type === 'checkbox' ? { indeterminate: {
          value: !!element.indeterminate, source: 'input.indeterminate' } } : {}) };
    }
    if (element.tagName === 'SUMMARY' && nativeControl(element)) {
      return { expanded: { value: !!element.parentElement.open, source: 'details.open' } };
    }
    return null;
  };
  for (const element of document.querySelectorAll('[data-exomina-node]')) element.removeAttribute('data-exomina-node');
  const candidates = document.querySelectorAll('a,button,input,textarea,select,summary,[role],[contenteditable]');
  const elements = [];
  let inspected = 0;
  for (const element of candidates) {
    if (inspected >= maxCandidates || elements.length >= maxElements) { elementsTruncated = true; break; }
    inspected++;
    const role = roleOf(element);
    if (!(nativeControl(element) || interactive.has(role) || editableRoot(element)) || !visible(element)) continue;
    const index = elements.length, token = id + '-' + index, states = nativeStates(element);
    element.setAttribute('data-exomina-node', token);
    elements.push({index, tag:element.tagName, text:nameOf(element), selector:'[data-exomina-node="' + token + '"]',
      href:element.href || undefined, ...(role ? {role} : {}), ...(states ? {states} : {}),
      ...(element.matches(':disabled') || element.getAttribute('aria-disabled')?.toLowerCase() === 'true' ? {disabled:true} : {})});
  }
  return {elements, elementsTruncated, namesTruncated};
}

// Also injected into the page. Keep this function self-contained.
export function browserTextPage(source, offset, limit) {
  const splitsPair = index => /[\uD800-\uDBFF]/.test(source[index - 1] ?? '')
    && /[\uDC00-\uDFFF]/.test(source[index] ?? '');
  const start = splitsPair(offset) ? offset - 1 : offset;
  let end = Math.min(start + limit, source.length);
  if (splitsPair(end)) {
    // A one-unit page at a pair must include both units to make progress.
    end += end === start + 1 ? 1 : -1;
  }
  return {
    text: source.slice(start, end),
    offset: start,
    nextOffset: end < source.length ? end : null,
    totalCharacters: source.length,
  };
}

export function snapshotSource(id, input = {}) {
  const {offset, limit, include_elements} = snapshotOptions(input);
  const elementsExpr = include_elements
    ? `(${snapshotElements.toString()})(${JSON.stringify(id)})`
    : '{ elements: [], elementsTruncated: false, namesTruncated: false, elementsOmitted: true }';
  return `(() => {
    const main = document.querySelector('main,article,[role="main"],#mw-content-text');
    const mainText = main?.innerText || '';
    const fullText = mainText || document.body?.innerText || '';
    const page = (${browserTextPage.toString()})(
      fullText, Math.min(${offset}, fullText.length), ${limit}
    );
    return { url: location.href, title: document.title, readyState: document.readyState,
      text: page.text, textScope: mainText ? 'main content' : 'page',
      textOffset: page.offset, totalTextLength: page.totalCharacters, nextOffset: page.nextOffset,
      textTruncated: page.nextOffset !== null,
      ...${elementsExpr} };
  })()`;
}

export function actionSource(command) {
  const { action, input, expiresAt } = command;
  if (!/^\[data-exomina-node="[\w-]+"\]$/.test(input.selector || '')) throw Error('Read a fresh browser snapshot and use one of its selectors.');
  return `(() => {
    if(Date.now()>${expiresAt})throw Error('This browser action expired.');
    const e=document.querySelector(${JSON.stringify(input.selector)});if(!e)throw Error('The page changed. Read a new snapshot first.');
    e.scrollIntoView({block:'center'});e.focus();
    ${action === 'type' ? `if(!('value' in e)&&!e.isContentEditable)throw Error('Target is not editable');if(e.isContentEditable)e.textContent=${JSON.stringify(input.text)};else{const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const d=Object.getOwnPropertyDescriptor(p,'value');if(d?.set)d.set.call(e,${JSON.stringify(input.text)});else e.value=${JSON.stringify(input.text)};}e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;` : `const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};`}
  })()`;
}
