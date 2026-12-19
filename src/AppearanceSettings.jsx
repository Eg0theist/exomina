import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Monitor, RotateCcw, Search, Settings2, X } from 'lucide-react';
import { api } from './transport.js';
import { revise } from './FeatureBuildCard.jsx';
import { CHAT_LAYOUTS, CHAT_WIDTHS, READING_FONTS, TEXT_SIZES, THEMES, contrastRatio, normalizeAppearance, resolveTheme } from '../desktop/themes.mjs';
import { themeArtwork } from './appearance.js';
import './appearance.css';
import {UI_SCALES} from '../desktop/ui-zoom.mjs';
import PaletteEditor from './PaletteEditor.jsx';
import './settings-appearance.css';

/** A miniature Exomina window using the theme's actual artwork and colours. */
function ThemePreview({ theme }) {
  const { ground, ink, accent, leaf, warm } = theme.colors;
  const art = theme.artwork || theme.preview;
  return <span className={`tp ${theme.effect ? 'tp-' + theme.effect : ''} ${art ? 'tp-artwork' : ''}`} style={{ '--g': ground, '--i': ink, '--a': accent, '--l': leaf, '--w': warm, '--theme-art': art ? themeArtwork({ artwork: art }) : 'none' }} aria-hidden="true">
    {theme.effect === 'matrix' && <span className="tp-rain">{['ﾏ01ﾘｸ7', 'ｼ9ﾄ0ﾒ', '01ﾈﾊ6', 'ｳ7ﾐ10', '8ﾖｶ01', 'ﾆ0ﾑ9ﾗ'].map((code, i) => <i key={i}>{code}</i>)}</span>}
    <span className="tp-side"><i /><i /><i /><i /></span>
    <span className="tp-main"><span className="tp-bubble" /><span className="tp-line" /><span className="tp-line short" /><span className="tp-composer"><s /><b /></span></span>
  </span>;
}

function Segmented({ label, value, options, onChange, disabled, render }) {
  function move(event,index){if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?options.length-1:(index+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1)+options.length)%options.length;onChange(options[next].id);event.currentTarget.parentElement.children[next]?.focus();}
  return <div className="segmented" role="radiogroup" aria-label={label}>{options.map((option,index) => <button type="button" role="radio" key={option.id} aria-checked={value === option.id} tabIndex={value===option.id?0:-1} disabled={disabled} className={value === option.id ? 'selected' : ''} onKeyDown={event=>move(event,index)} onClick={() => value !== option.id && onChange(option.id)}>{render ? render(option) : option.name}</button>)}</div>;
}

const TEXT_PRESETS = {
  dark: [['#f4ede1', 'Warm white'], ['#e6e9ef', 'Cool white'], ['#d4f0e0', 'Mint'], ['#d3e2ff', 'Sky'], ['#e5d9ff', 'Lavender'], ['#ffdcae', 'Amber']],
  light: [['#111111', 'Ink'], ['#3a2a1b', 'Sepia'], ['#18284a', 'Navy'], ['#1c3a2a', 'Forest'], ['#3d1f3f', 'Plum'], ['#4a1f1a', 'Oxblood']],
};

/** Custom text colour over any theme, with a live contrast check against its background. */
function TextColor({ appearance, onChange, busy }) {
  const prefersDark = typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = resolveTheme(appearance, prefersDark);
  const color = appearance.textColor;
  const ratio = color ? contrastRatio(color, theme.colors.ground) : null;
  return <div className="settings-row text-color-row"><div><strong>Text colour</strong><p>Use the theme colour, or choose your own.</p>
    {ratio !== null && ratio < 4.5 && <p className="inline-error" role="status">Low contrast on {theme.name} ({ratio.toFixed(1)}:1). Text may be hard to read; 4.5:1 or more is recommended.</p>}</div>
    <div className="text-color-controls">
      <button type="button" className={`text-swatch theme-default ${!color ? 'selected' : ''}`} disabled={busy} onClick={() => color && onChange({ textColor: '' })} title="Use the theme’s text colour" aria-pressed={!color}><span style={{ background: theme.colors.ink }} />Theme</button>
      {TEXT_PRESETS[theme.scheme].map(([hex, name]) => <button type="button" key={hex} className={`text-swatch ${color === hex ? 'selected' : ''}`} disabled={busy} title={name} aria-label={`Text colour ${name}`} aria-pressed={color === hex} onClick={() => onChange({ textColor: hex })}><span style={{ background: hex }} /></button>)}
      <label className="text-swatch custom" title="Choose any colour"><input type="color" value={color || theme.colors.ink} disabled={busy} onChange={event => onChange({ textColor: event.target.value.toLowerCase() })} aria-label="Custom text colour" /><span>Custom</span></label>
    </div></div>;
}

const MOTION = [{ id: 'system', name: 'Follow system' }, { id: 'reduced', name: 'Always reduce' }];
const APPEARANCE_TABS=[['theme','Theme & colour'],['reading','Reading'],['window','Window & motion']];
const THEME_FILTERS=[['all','All'],['dark','Dark'],['light','Light'],['animated','Animated'],['artwork','Artwork'],['added','Added']];
// Installed theme packages that are switched off have no catalog entry yet, so they get a neutral look.
const NEUTRAL_COLORS={ground:'#2a2a2e',ink:'#9a9aa2',accent:'#6c6c76',leaf:'#55555d',warm:'#7a7a82'};
const offTheme=row=>({id:row.theme,name:row.name,description:row.description||'',scheme:'dark',colors:NEUTRAL_COLORS,off:true});
const errorMessage=e=>String(e?.message||e||'Something went wrong.').replace(/^Error invoking remote method '[^']*': (Error: )?/,'');
// The live catalog change remounts this panel, so a message written just before it is carried over.
let carried={notice:'',error:'',at:0};
const carriedNow=()=>Date.now()-carried.at<8000?carried:{notice:'',error:''};

export default function AppearanceSettings({ appearance: value, onChange, Toggle, busy = false, windowState, onBuild }) {
  const appearance = normalizeAppearance(value);
  const instanceId=useId();
  const [tab,setTab]=useState('theme');
  const [filter,setFilter]=useState('all');
  const [query,setQuery]=useState('');
  const [expanded,setExpanded]=useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [rows,setRows]=useState([]),[pending,setPending]=useState(new Set()),[managedId,setManagedId]=useState(null);
  const [error,setErrorState]=useState(()=>carriedNow().error),[notice,setNoticeState]=useState(()=>carriedNow().notice);
  const say=(nextNotice,nextError)=>{carried={notice:nextNotice||'',error:nextError||'',at:Date.now()};setNoticeState(nextNotice||'');setErrorState(nextError||'');};
  const serial=useRef(0),alive=useRef(true);
  const refresh=async()=>{const n=++serial.current;const view=await api.invoke('features.view',{});if(n===serial.current&&alive.current)setRows((view?.packages||[]).filter(row=>row.theme));};
  useEffect(()=>{
    alive.current=true;refresh().catch(()=>{});
    const off=api.onEvent?.(event=>{if(event.type==='state.changed')refresh().catch(()=>{});});
    return()=>{alive.current=false;serial.current++;off?.();};
  },[]);
  async function act(key,operation,message){
    setPending(old=>new Set([...old,key]));say('','');
    try{await operation();if(message)say(message,'');await refresh();}
    catch(e){say('',errorMessage(e));await refresh().catch(()=>{});}
    finally{if(alive.current)setPending(old=>{const next=new Set(old);next.delete(key);return next;});}
  }
  const working=pending.size>0,is=key=>pending.has(key);
  const useRow=row=>act('theme:'+row.id,async()=>{if(!row.enabled)await api.invoke('features.change',{id:row.id,action:'enable'});await api.invoke('features.useTheme',{id:row.id});});
  const change=(row,action,message)=>act(action+':'+row.id,()=>api.invoke('features.change',{id:row.id,action}),message);
  // Removed themes leave the picker; the ones in use stay, so the app can never lose its look.
  const hidden = new Set(appearance.hiddenThemes), inUse = new Set([appearance.theme, appearance.lightTheme, appearance.darkTheme]);
  const shown = theme => !hidden.has(theme.id) || inUse.has(theme.id);
  const darkThemes = THEMES.filter(theme => theme.scheme === 'dark' && shown(theme));
  const lightThemes = THEMES.filter(theme => theme.scheme === 'light' && shown(theme));
  const animated = theme => ['matrix', 'palimpsest', 'nightshift', 'heliograph', 'fathom', 'solaris', 'rapture', 'skynet', 'scene'].includes(theme.effect);
  const rowOf=id=>rows.find(row=>row.theme===id);
  const isPackage=theme=>!!theme.live||!!theme.off;
  const allThemes=[...THEMES,...rows.filter(row=>!THEMES.some(theme=>theme.id===row.theme)).map(offTheme)];
  const themes=allThemes.filter(theme=>(isPackage(theme)||shown(theme))&&(filter==='all'||filter==='added'&&isPackage(theme)||filter==='animated'&&animated(theme)||filter==='artwork'&&theme.artwork||theme.scheme===filter)&&[theme.name,theme.description].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const ordered=themes;
  // Collapsed, the grid keeps the first built-in themes and every installed package theme, so added themes are never hidden behind "Show all".
  const visibleThemes=expanded||query.trim()?ordered:[...ordered.filter(theme=>!isPackage(theme)).slice(0,8),...ordered.filter(isPackage)];
  const byId = id => THEMES.find(theme => theme.id === id);
  const current=resolveTheme(appearance,typeof window!=='undefined'&&window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const panelRow=rowOf(managedId)||rowOf(current.id);
  const setHidden = ids => onChange({ hiddenThemes: [...new Set(ids)].sort() });
  function themeKey(event){if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();const buttons=[...event.currentTarget.closest('.theme-grid').querySelectorAll('[role="radio"]')],index=buttons.indexOf(event.currentTarget);const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(['ArrowRight','ArrowDown'].includes(event.key)?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();if(!buttons[next]?.dataset.off)buttons[next]?.click();}
  const card = theme => { const { id, name, description } = theme, pkg = isPackage(theme), row = pkg ? rowOf(id) : null, off = !!theme.off || (pkg && !!row && !row.enabled), starting = !!row && is('theme:' + row.id);
    return <div className="theme-card-wrap" key={id}><button type="button" role="radio" aria-label={name + (off ? ' (off)' : '')} title={description} aria-checked={appearance.theme === id} data-off={off || undefined} tabIndex={appearance.theme===id||(!visibleThemes.some(item=>item.id===appearance.theme)&&visibleThemes[0]?.id===id)?0:-1} disabled={busy || working} className={`theme-card ${appearance.theme === id ? 'selected' : ''} ${off ? 'is-off' : ''}`} onKeyDown={themeKey} onClick={() => { if (off) { if (row) useRow(row); } else if (appearance.theme !== id) onChange({ theme: id }); }}>
      <ThemePreview theme={theme} /><span className="theme-card-text"><strong>{name}</strong>{pkg && <span className="theme-card-tags"><span className="theme-tag">{row?.origin === 'imported' ? 'Shared' : 'Added'}</span>{off && <span className="theme-tag theme-off">Off</span>}</span>}{starting && <span className="theme-card-wait" role="status">Waiting for approval…</span>}</span>{appearance.theme === id && <span className="theme-card-check"><Check size={12} strokeWidth={2.6} /></span>}
    </button>{!pkg && !inUse.has(id) && <button type="button" className="theme-remove" disabled={busy} aria-label={`Remove ${name} from the theme list`} title="Remove from the list (you can restore it below)" onClick={() => setHidden([...hidden, id])}><X size={12} /></button>}
    {pkg && row && <button type="button" className="theme-remove theme-manage" aria-label={`Manage ${name}`} title="Manage this theme package" onClick={() => setManagedId(id)}><Settings2 size={12} /></button>}</div>; };
  return <section className="settings-section appearance-studio" id="settings-appearance">
    <div className="section-title"><h2>Appearance</h2></div>
    <div className="appearance-tabs" role="tablist" aria-label="Appearance sections">{APPEARANCE_TABS.map(([id,label],index)=><button type="button" key={id} id={`${instanceId}-${id}-tab`} role="tab" aria-selected={tab===id} tabIndex={tab===id?0:-1} aria-controls={`${instanceId}-${id}`} onClick={()=>setTab(id)} onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?APPEARANCE_TABS.length-1:(index+(event.key==='ArrowRight'?1:-1)+APPEARANCE_TABS.length)%APPEARANCE_TABS.length;setTab(APPEARANCE_TABS[next][0]);event.currentTarget.parentElement.children[next]?.focus();}}>{label}</button>)}</div>
    <div role="tabpanel" id={`${instanceId}-theme`} aria-labelledby={`${instanceId}-theme-tab`} hidden={tab!=='theme'}>
    <div className="appearance-current"><ThemePreview theme={current}/><div><span>Current theme</span><strong>{appearance.theme==='system'?`${current.name} · System`:current.name}</strong><p>{appearance.customPalette?'Custom colours':current.description}</p></div></div>
    <div className="settings-row appearance-system"><div><strong>Match system appearance</strong><p>Switch with your system’s light and dark mode.</p></div><Toggle label="Match system appearance" checked={appearance.theme==='system'} disabled={busy} onChange={enabled=>onChange({theme:enabled?'system':current.id})}/></div>
    {hidden.size > 0 && <div className="theme-removed"><button type="button" className="theme-removed-toggle" aria-expanded={showRemoved} onClick={() => setShowRemoved(!showRemoved)}>{hidden.size} removed {hidden.size === 1 ? 'theme' : 'themes'} · {showRemoved ? 'Hide' : 'Show'}</button>
      {showRemoved && <div className="theme-removed-list">{[...hidden].map(byId).filter(Boolean).map(theme => <span key={theme.id}><ThemePreview theme={theme} /><strong>{theme.name}</strong><button type="button" className="secondary-button" disabled={busy} onClick={() => setHidden([...hidden].filter(id => id !== theme.id))}><RotateCcw size={12} />Restore</button></span>)}</div>}</div>}
    {appearance.theme === 'system' && <div className="settings-row theme-pair"><div><strong><Monitor size={14} />Follows your system light or dark mode</strong><p>Choose which theme to use for each.</p></div><div className="theme-pair-selects">
      <label>Light<select value={appearance.lightTheme} disabled={busy} onChange={event => onChange({ lightTheme: event.target.value })}>{lightThemes.map(theme => <option key={theme.id} value={theme.id}>{theme.name}</option>)}</select></label>
      <label>Dark<select value={appearance.darkTheme} disabled={busy} onChange={event => onChange({ darkTheme: event.target.value })}>{darkThemes.map(theme => <option key={theme.id} value={theme.id}>{theme.name}</option>)}</select></label>
    </div></div>}
    <div className="theme-browser"><div className="theme-browser-toolbar"><div className="theme-filters" aria-label="Theme filters">{THEME_FILTERS.map(([id,label])=><button type="button" key={id} aria-pressed={filter===id} onClick={()=>{setFilter(id);setExpanded(false);}}>{label}</button>)}</div><button type="button" className="theme-import" disabled={working} onClick={()=>act('import',async()=>{await api.invoke('features.import',{});})}>Open a shared theme…</button><label className="theme-search"><Search size={14} aria-hidden="true"/><input type="search" aria-label="Find themes" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Find a theme"/></label></div><div className="theme-grid" role="radiogroup" aria-label="Theme">{visibleThemes.map(card)}</div>{error&&<p className="inline-error" role="alert">{error}</p>}{notice&&<p className="feature-notice" role="status">{notice}</p>}{panelRow&&<div className="theme-package" role="group" aria-label={`${panelRow.name} theme package`}><div className="theme-package-head"><span className="theme-package-label">Theme package</span><strong>{panelRow.name}</strong><span>{panelRow.version}</span><span className="theme-tag">{panelRow.origin==='imported'?'Shared':'Added'}</span>{!panelRow.enabled&&<span className="theme-tag theme-off">Off</span>}</div>{panelRow.description&&<p>{panelRow.description}</p>}{panelRow.error&&<p className="inline-error" role="status">{panelRow.error}</p>}<div className="theme-package-actions">{onBuild&&<button type="button" onClick={()=>onBuild(revise(panelRow.id,panelRow.version))}>Revise in chat</button>}{panelRow.shareable&&<button type="button" disabled={is('share:'+panelRow.id)} onClick={()=>act('share:'+panelRow.id,async()=>{const saved=await api.invoke('features.export',{id:panelRow.id});if(saved?.saved)say(`Saved to ${saved.saved}`,'');})}>Share…</button>}{panelRow.canRollback&&<button type="button" disabled={working} onClick={()=>change(panelRow,'rollback','Previous version restored. Feature data was kept.')}>Restore previous version{panelRow.previousVersion?` (${panelRow.previousVersion})`:''}</button>}{panelRow.enabled&&<button type="button" disabled={working} onClick={()=>change(panelRow,'disable',current.id===panelRow.theme?`${panelRow.name} is off. Exomina shows its fallback theme until you choose another under Appearance.`:`${panelRow.name} is off.`)}>Turn off</button>}<button type="button" disabled={working} onClick={()=>change(panelRow,'remove','Feature removed. Saved feature data was kept.')}>Remove</button></div></div>}{!visibleThemes.length&&<p className="theme-empty" role="status">No themes match this search.</p>}{(expanded||ordered.length>visibleThemes.length)&&!query.trim()&&<button className="theme-expand" type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'Show fewer themes':`Show all ${ordered.length} themes`}</button>}</div>
    <PaletteEditor appearance={appearance} onChange={onChange} busy={busy}/>
    </div>
    <div role="tabpanel" id={`${instanceId}-reading`} aria-labelledby={`${instanceId}-reading-tab`} hidden={tab!=='reading'}>
    <div className={`reading-sample ${appearance.chatLayout === 'margin-script' ? 'is-margin-script' : ''}`} style={{ fontFamily: READING_FONTS.find(font => font.id === appearance.readingFont).stack, fontSize: `${TEXT_SIZES.find(size => size.id === appearance.textSize).px}px` }}>
      <span className="reading-sample-label">Reading preview</span>
      {appearance.chatLayout === 'margin-script'
        ? <div className="reading-sample-script"><div className="reading-sample-turn"><span className="reading-sample-gutter"><strong>You</strong><time>17:10</time></span><p className="reading-sample-user">How does the transcript read without boxes?</p></div><div className="reading-sample-turn"><span className="reading-sample-gutter"><strong>Vesper</strong><time>17:10</time></span><p>A quiet place for a complicated thought. Speaker names sit in the left margin while prose runs down one uninterrupted column. <code>Code stays monospaced.</code></p></div></div>
        : <p>A quiet place for a complicated thought. Your messages use this font and size. <code>Code stays monospaced.</code></p>}
    </div>
    <div className="settings-row"><div><strong>Conversation layout</strong><p>Switch between classic message framing and a left-gutter literary transcript.</p></div><Segmented label="Conversation layout" value={appearance.chatLayout} options={CHAT_LAYOUTS} disabled={busy} onChange={chatLayout => onChange({ chatLayout })} /></div>
    <div className="settings-row reading-row"><div><strong>Reading font</strong><p>For your conversations.</p></div><Segmented label="Reading font" value={appearance.readingFont} options={READING_FONTS} disabled={busy} onChange={readingFont => onChange({ readingFont })} render={font => <span style={{ fontFamily: font.stack }}>{font.name}</span>} /></div>
    <div className="settings-row"><div><strong>Text size</strong><p>Size of messages in chats.</p></div><Segmented label="Text size" value={appearance.textSize} options={TEXT_SIZES} disabled={busy} onChange={textSize => onChange({ textSize })} render={size => <span style={{ fontSize: `${11.5 + TEXT_SIZES.indexOf(size) * 0.75}px` }}>{size.name}</span>} /></div>
    <TextColor appearance={appearance} onChange={onChange} busy={busy} />
    <div className="settings-row"><div><strong>Conversation width</strong><p>How wide messages and the message box may grow.</p></div><Segmented label="Conversation width" value={appearance.chatWidth} options={CHAT_WIDTHS} disabled={busy} onChange={chatWidth => onChange({ chatWidth })} /></div>
    <div className="settings-row"><div><strong>Progress updates in Hide HUD</strong><p>Keep progress notes, milestones and follow-ups visible in the reading column while the HUD is hidden (Ctrl+Shift+H).</p></div><Toggle label="Progress updates in Hide HUD" checked={appearance.hudShowUpdates} disabled={busy} onChange={hudShowUpdates => onChange({ hudShowUpdates })} /></div>
    <div className="settings-row"><div><strong>Reasoning (CoT) in Hide HUD</strong><p>Show chain-of-thought reasoning in the reading column while the HUD is hidden.</p></div><Toggle label="Reasoning (CoT) in Hide HUD" checked={appearance.hudShowCot} disabled={busy} onChange={hudShowCot => onChange({ hudShowCot })} /></div>
    </div>
    <div role="tabpanel" id={`${instanceId}-window`} aria-labelledby={`${instanceId}-window-tab`} hidden={tab!=='window'}>
    <div className="settings-row"><div><strong>Interface size</strong><p>Scale menus, buttons and text. Ctrl/Cmd + plus or minus; Ctrl/Cmd + 0 resets.</p></div><select aria-label="Interface size" disabled={busy} value={appearance.uiScale} onChange={event=>onChange({uiScale:Number(event.target.value)})}>{UI_SCALES.map(scale=><option key={scale} value={scale}>{Math.round(scale*100)}%</option>)}</select></div>
    {windowState && <div className="settings-row"><div><strong>Borderless window</strong><p>Use a theme-matched title bar.</p>{windowState.borderless !== appearance.borderless && <p className="window-style-notice" role="status">Applies when Exomina next starts.</p>}</div><Toggle label="Borderless window" checked={appearance.borderless} disabled={busy} onChange={borderless => onChange({ borderless })} /></div>}
    <div className="settings-row"><div><strong>Ambient glow</strong><p>A faint wash of the theme’s accent behind your chats.</p></div><Toggle label="Ambient glow" checked={appearance.glow} disabled={busy} onChange={glow => onChange({ glow })} /></div>
    <div className="settings-row"><div><strong>Reduce motion</strong><p>Turns off animations and transitions.</p></div><Segmented label="Reduce motion" value={appearance.motion} options={MOTION} disabled={busy} onChange={motion => onChange({ motion })} /></div>
    </div>
  </section>;
}
