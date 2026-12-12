import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import { api } from './transport.js';
import useDismiss from './useDismiss.js';
import { COUNCIL_SEATS } from '../desktop/council.mjs';
import { effortText } from './ModelPicker.jsx';

const displayError = error => (error?.message || String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');

const CouncilSeatsPicker = memo(function CouncilSeatsPicker({ catalog, connections, providerModels, usage, modelPreferences, own, seats, hidden, disabled, saving, onChange, onSetDefault, openSignal = 0 }) {
  const area = useRef(null);
  const trigger = useRef(null);
  const modeField = useRef(null);
  const newSeatField = useRef(null);
  const [open, setOpen] = useState(false);
  const [spotlight, setSpotlight] = useState(false);
  const [adding, setAdding] = useState(false);
  const [models, setModels] = useState(null);
  const [error, setLoadError] = useState('');
  const preferences = modelPreferences;
  const close = useCallback(event => {
    setOpen(false);
    setAdding(false);
    if (event?.key === 'Escape') trigger.current?.focus();
  }, []);
  useDismiss(area, open && !hidden, close);
  useEffect(() => {
    if (hidden) close();
  }, [hidden, close]);
  useEffect(() => {
    if (!openSignal || disabled || hidden) return;
    setOpen(true);
    setSpotlight(true);
    const timer = setTimeout(() => setSpotlight(false), 1900);
    return () => clearTimeout(timer);
  }, [openSignal, disabled, hidden]);
  useEffect(() => {
    if (!open || hidden) return;
    modeField.current?.focus();
  }, [open, hidden]);
  useEffect(() => {
    if (adding) newSeatField.current?.focus();
  }, [adding]);
  useEffect(() => {
    if (!open || hidden) return;
    let current = true;
    api.invoke('council.models').then(result => {
      if (!current) return;
      setModels(result);
      setLoadError('');
    }).catch(err => {
      if (!current) return;
      setModels(null);
      setLoadError(displayError(err));
    });
    return () => { current = false; };
  }, [open, hidden, connections, providerModels, usage, preferences]);

  const groups = catalog.flatMap(({ id, name }) => {
    const helpers = models?.filter(item => item.provider === id) || [];
    if (!helpers.length) return [];
    const automatic = helpers.filter(item => !item.requiresExplicitSelection);
    const available = automatic.filter(item => item.available);
    const best = {
      provider: id, model: 'auto', label: 'Best available', available: available.length > 0,
      efforts: [...new Set(available.flatMap(item => item.efforts))],
      reason: automatic[0]?.reason || 'Choose a specific model for this AI.',
    };
    return [{ id, name, options: [best, ...helpers.filter(item => !['auto', 'default'].includes(item.model))] }];
  });
  const keyOf = ({ provider, model }) => JSON.stringify([provider, model]);
  const options = groups.flatMap(group => group.options);
  const used = seats.map(keyOf);
  const canAdd = seats.length < COUNCIL_SEATS && options.some(option => option.available && !used.includes(keyOf(option)));
  const editSeat = (index, next) => {
    const updated = [...seats];
    updated[index] = next;
    onChange(updated);
  };

  return <div className="council-seats-picker" ref={area}>
    <button type="button" className="council-seats-toggle" ref={trigger} aria-label="Council seats" title="Council seats"
      aria-haspopup="dialog" aria-expanded={open && !hidden} disabled={disabled} onClick={() => open ? close() : setOpen(true)}>
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    {open && !hidden && <div className={`popover council-seats-popover${spotlight ? ' nav-spotlight' : ''}`} role="dialog" aria-label="Council seats" aria-busy={saving}>
      <h2>Council seats</h2>
      <p>Each seat answers on its own before the reply. Seats can read this chat, saved context, files and the web, and run checks, but never change anything. It uses that AI's own plan.</p>
      {!own && <p>Follows the default for new chats.</p>}
      <select ref={modeField} aria-label="Council seat selection" aria-disabled={saving}
        value={seats.length || adding ? 'explicit' : 'auto'} onChange={event => {
          if (saving) return;
          if (event.target.value === 'explicit') setAdding(true);
          else {
            setAdding(false);
            if (seats.length) onChange([]);
          }
        }}>
        <option value="auto">Auto (one seat per other connected AI)</option>
        <option value="explicit" disabled={!seats.length && !canAdd}>Choose seats</option>
      </select>
      {error ? <p role="alert">{error}</p> : models === null ? <p role="status">Loading models…</p> : !groups.length && <p>No connected Council models.</p>}
      {(adding ? [...seats, null] : seats).map((seat, index) => {
        const key = seat ? keyOf(seat) : '';
        const selected = options.find(option => keyOf(option) === key);
        const reported = seat && providerModels?.[seat.provider]?.find(item => item.id === seat.model);
        const providerName = catalog.find(item => item.id === seat?.provider)?.name || seat?.provider;
        const currentLabel = seat?.model === 'auto' ? providerName + ' · Best available' : reported?.label || seat?.model;
        const efforts = selected?.efforts || [];
        const billingNote = selected?.billingNote || reported?.billingNote;
        return <div key={index} className="council-seat">
          <select ref={seat ? undefined : newSeatField} aria-label={`Seat ${index + 1} model`} aria-disabled={saving} value={key} onChange={event => {
            if (saving) return;
            const option = options.find(item => keyOf(item) === event.target.value);
            if (!option || !option.available) return;
            const effort = option.efforts.includes(seat?.effort) ? seat.effort : '';
            if (!seat) setAdding(false);
            editSeat(index, { provider: option.provider, model: option.model, effort });
          }}>
            {!seat && <option value="" disabled>Choose a model</option>}
            {seat && !selected && <option value={key} disabled>{currentLabel} (unavailable)</option>}
            {groups.map(group => <optgroup key={group.id} label={group.name}>
              {group.options.map(option => {
                const value = keyOf(option);
                const label = option.model === 'auto' ? `${option.label} · ${group.name}` : option.label;
                return <option key={value} value={value} disabled={!option.available || (value !== key && used.includes(value))}>
                  {label}{!option.available ? ` · ${option.reason}` : ''}
                </option>;
              })}
            </optgroup>)}
          </select>
          <select aria-label={`Seat ${index + 1} effort`} aria-disabled={saving || !seat} value={seat?.effort || ''} disabled={!seat}
            onChange={event => { if (!saving) editSeat(index, { ...seat, effort: event.target.value }); }}>
            <option value="">Auto</option>
            {efforts.map(effort => <option key={effort} value={effort}>{effortText(reported?.efforts, effort)}</option>)}
            {seat?.effort && !efforts.includes(seat.effort) && <option value={seat.effort} disabled>{effortText(reported?.efforts, seat.effort)} (unavailable)</option>}
          </select>
          <button type="button" className="icon-button" aria-label={`Remove seat ${index + 1}`} title="Remove seat" disabled={saving}
            onClick={() => seat ? onChange(seats.filter((_, i) => i !== index)) : setAdding(false)}><X size={14} /></button>
          {billingNote && <p role="note">{billingNote}</p>}
        </div>;
      })}
      <button type="button" className="secondary-button council-add-seat" disabled={saving || adding || !canAdd}
        onClick={() => setAdding(true)}><Plus size={13} />Add seat</button>
      <div className="council-seats-actions">
        <button type="button" className="text-button" disabled={saving || adding} onClick={onSetDefault}>Use for new chats</button>
        <button type="button" className="text-button" disabled={saving || !own} onClick={() => {
          setAdding(false);
          onChange(null);
        }}>Reset to default</button>
      </div>
    </div>}
  </div>;
});

export default CouncilSeatsPicker;
