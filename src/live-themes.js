// The window's copy of the live theme catalog. Theme packages are read from the
// app and registered here whenever they change, so a new theme can be chosen at once.
import {useEffect,useState} from 'react';
import {api} from './transport.js';
import {registerLiveThemes} from '../desktop/themes.mjs';

let version=0,request=0;
const listeners=new Set();
export async function loadLiveThemes(){
  const serial=++request;
  try{const list=await api.invoke('themes.live');if(serial!==request||!Array.isArray(list))return;registerLiveThemes(list);version++;for(const listener of listeners)listener(version);}
  catch{/* Without the app's answer the built-in themes are simply all there is. */}
}
/** Re-renders its caller whenever the live catalog changes. */
export function useLiveThemes(){
  const [value,setValue]=useState(version);
  useEffect(()=>{listeners.add(setValue);setValue(version);return()=>{listeners.delete(setValue);};},[]);
  return value;
}
export function watchLiveThemes(){
  loadLiveThemes();
  const unsubscribe=api.onEvent?.(event=>{if(event.type==='themes.changed'||event.type==='transport.reconnected')loadLiveThemes();});
  return()=>unsubscribe?.();
}
