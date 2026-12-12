// Live keystrokes on Meridian's rendered keyboard: which keys are down. Pure state, no DOM writes.
// Keys are matched by KeyboardEvent.code (the physical key), so the rendered key under your finger
// goes down whatever layout Windows is set to.

/** Keys Windows reports only when released (no keydown reaches the app): shown as a short press. */
export const RELEASE_ONLY_KEYS=new Set(['PrintScreen']);

/** Whether keystrokes typed into this element may be shown on the keyboard: the message box, or no
 *  text field at all. Never other fields, which can hold passwords, keys or search terms. */
export function showsKeystrokes(el){
  if(!el||typeof el!=='object')return true;
  const tag=String(el.tagName||'').toUpperCase();
  if(tag==='TEXTAREA')return typeof el.getAttribute==='function'&&el.getAttribute('aria-label')==='Message';
  if(tag==='INPUT'||tag==='SELECT')return false;
  return !el.isContentEditable;
}

/** Tracks pressed keys and reports each change once through onChange(code, down).
 *  - Repeats while a key is held change nothing.
 *  - AltGr on Windows arrives as Control-left plus Alt-right: the synthetic Control is never shown.
 *  - releaseAll() lets go of everything (window blur, hidden window), so no key sticks down. */
export function createKeyPresses({onChange,setTimer=(fn,ms)=>setTimeout(fn,ms),flashMs=140,altGrWindowMs=50}={}){
  const down=new Map(),phantom=new Set();
  const set=(code,on)=>{try{onChange?.(code,on);}catch{}};
  return {
    keydown(event,visible=true){
      const code=event?.code;
      if(!code||typeof code!=='string')return;
      if(code==='AltRight'){
        const ctrl=down.get('ControlLeft');
        if(ctrl!==undefined&&Math.abs((event.timeStamp??0)-ctrl)<=altGrWindowMs){down.delete('ControlLeft');phantom.add('ControlLeft');set('ControlLeft',false);}
      }
      if(!visible||down.has(code))return;
      down.set(code,event.timeStamp??0);
      set(code,true);
    },
    keyup(event,visible=true){
      const code=event?.code;
      if(!code||typeof code!=='string')return;
      if(phantom.delete(code))return;
      if(down.delete(code)){set(code,false);return;}
      if(visible&&RELEASE_ONLY_KEYS.has(code)){set(code,true);setTimer(()=>set(code,false),flashMs);}
    },
    releaseAll(){
      const codes=[...down.keys()];
      down.clear();phantom.clear();
      for(const code of codes)set(code,false);
    },
    isDown:code=>down.has(code),
    get size(){return down.size;}
  };
}
