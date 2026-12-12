// Frozen synthetic state questions. No external pages, accounts or model calls.
const card = (id, family, html, setup, key, expected, source) => ({id, family, html, setup, key, expected, source});
export const browserStateCases = [
  card('C1','native checkbox','<label><input id="target" type="checkbox">Include archived</label>','', 'checked',false,'input.checked'),
  card('C2','native checkbox','<label><input id="target" type="checkbox">Include archived</label>','target.checked=true', 'checked',true,'input.checked'),
  card('C3','native checkbox','<label><input id="target" type="checkbox" checked>Include archived</label>','target.checked=false', 'checked',false,'input.checked'),
  card('C4','native checkbox','<label><input id="target" type="checkbox" aria-checked="true">Include archived</label>','target.indeterminate=true', 'checked','mixed','input.indeterminate'),
  card('R1','native radio','<label><input id="target" type="radio" name="layout">Compact layout</label>','', 'checked',false,'input.checked'),
  card('R2','native radio','<label><input id="target" type="radio" name="layout">Compact layout</label>','target.checked=true', 'checked',true,'input.checked'),
  card('R3','native radio','<label><input id="target" type="radio" name="layout" checked>Compact layout</label>','target.checked=false', 'checked',false,'input.checked'),
  card('R4','native radio','<label><input id="target" type="radio" name="layout" aria-checked="false">Compact layout</label>','target.checked=true', 'checked',true,'input.checked'),
  card('A1','ARIA checked','<div id="target" role="checkbox" tabindex="0" aria-label="Include archived" aria-checked="mixed"></div>','', 'checked','mixed','aria-checked'),
  card('A2','ARIA checked','<div id="target" role="switch" tabindex="0" aria-label="Compact layout" aria-checked="false"></div>','', 'checked',false,'aria-checked'),
  card('A3','ARIA checked','<div id="target" role="radio" tabindex="0" aria-label="Compact layout"></div>','', 'checked',null,'aria-checked'),
  card('A4','ARIA checked','<div id="target" role="switch" tabindex="0" aria-label="Compact layout" aria-checked="mixed"></div>','', 'checked',null,'aria-checked'),
  card('D1','disclosure','<details><summary id="target">Report options</summary><p>Details</p></details>','', 'expanded',false,'details.open'),
  card('D2','disclosure','<details><summary id="target">Report options</summary><p>Details</p></details>','target.parentElement.open=true', 'expanded',true,'details.open'),
  card('D3','disclosure','<div id="target" role="combobox" tabindex="0" aria-label="Report options" aria-expanded="true"></div>','', 'expanded',true,'aria-expanded'),
  card('D4','disclosure','<div id="target" role="combobox" tabindex="0" aria-label="Report options" aria-expanded="yes"></div>','', 'expanded',null,'aria-expanded'),
  card('P1','pressed','<button id="target" aria-pressed="true">Pin report</button>','', 'pressed',true,'aria-pressed'),
  card('P2','pressed','<button id="target" aria-pressed="false">Pin report</button>','', 'pressed',false,'aria-pressed'),
  card('P3','pressed','<button id="target" aria-pressed="mixed">Pin report</button>','', 'pressed','mixed','aria-pressed'),
  card('P4','pressed','<button id="target">Open report</button>','', 'pressed',undefined,undefined),
  card('S1','selected','<div id="target" role="tab" tabindex="0" aria-label="Recent reports" aria-selected="true"></div>','', 'selected',true,'aria-selected'),
  card('S2','selected','<div id="target" role="tab" tabindex="0" aria-label="Recent reports" aria-selected="false"></div>','', 'selected',false,'aria-selected'),
  card('S3','selected','<div id="target" role="option" tabindex="0" aria-label="Recent reports" aria-selected="1"></div>','', 'selected',null,'aria-selected'),
  card('S4','selected','<div id="target" role="treeitem" tabindex="0" aria-label="Recent reports"></div>','', 'selected',undefined,undefined),
];
export const browserStateFixture = item => '<!doctype html><meta charset="utf-8"><title>Control state fixture</title><style>body{font:18px sans-serif;margin:32px;color:#173440;background:#fbfaf4}input{width:22px;height:22px}button,summary,[role]{margin:12px;padding:12px;border:1px solid #53717b;min-height:22px}input,button,summary,[role]{accent-color:#346e8b}</style><main><h1>Report preferences</h1>'+item.html+'</main>';
