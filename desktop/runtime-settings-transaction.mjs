const pendingWrites = new WeakMap();
const forbidden=new Set(['__proto__','prototype','constructor']);
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function leaves(value,parts,result){
  if(plain(value)&&Object.keys(value).length){for(const name of Object.keys(value)){if(forbidden.has(name))throw Error('Invalid settings field.');leaves(value[name],[...parts,name],result);}}
  else result.push(parts);
}
function read(settings,parts){
  let value=settings;
  for(const part of parts){if(!value||typeof value!=='object'||!Object.hasOwn(value,part))return {exists:false};value=value[part];}
  return {exists:true,value:structuredClone(value)};
}
function restore(settings,parts,before){
  let target=settings;
  for(const part of parts.slice(0,-1)){if(!plain(target[part]))target[part]={};target=target[part];}
  if(before.exists)target[parts.at(-1)]=structuredClone(before.value);else delete target[parts.at(-1)];
}

/** Same-target writes settle before the next rollback baseline is captured. */
export async function beginSettingsTransaction(settings, payload) {
  if (!plain(settings) || !plain(payload)) {
    throw Error('Invalid settings transaction.');
  }
  const paths = [];
  for (const name of Object.keys(payload)) {
    if (forbidden.has(name)) {
      throw Error('Invalid settings field.');
    }
    leaves(payload[name], [name === 'voicePatch' ? 'voice' : name], paths);
  }
  const appearance = payload.appearance;
  if (plain(appearance) && Object.hasOwn(appearance, 'theme') &&
    !Object.hasOwn(appearance, 'customPalette')) {
    paths.push(['appearance', 'customPalette']);
  }

  const previous = pendingWrites.get(settings);
  let release;
  const turn = new Promise(resolve => { release = resolve; });
  pendingWrites.set(settings, turn);
  if (previous) {
    await previous;
  }
  function finish() {
    if (pendingWrites.get(settings) === turn) {
      pendingWrites.delete(settings);
    }
    release();
  }
  let entries;
  try {
    entries = paths.map(parts => ({parts, before: read(settings, parts)}));
  } catch (error) {
    finish();
    throw error;
  }
  let ended = false;
  return {
    commit() {
      if (!ended) {
        ended = true;
        finish();
      }
    },
    async rollback({persist = async () => {}, onRestore = () => {}} = {}) {
      if (ended) {
        return;
      }
      ended = true;
      try {
        let changed = false;
        for (const {parts, before} of entries) {
          if (!equal(read(settings, parts), before)) {
            restore(settings, parts, before);
            changed = true;
          }
        }
        if (changed) {
          onRestore();
          await persist();
        }
      } finally {
        finish();
      }
    },
  };
}
