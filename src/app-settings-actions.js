// Shared App orchestration; React owns refs, state and appearance effects.
export async function refreshAppState({api,setLoading,appearanceUpdates,usageUpdates,chatUpdates,isDesktop,selectedRef,windowFlag,dataRef,pendingModelPreferences,runsRef,setRuns,setQueues,setConnectorForms,setApprovals,setTitlesPending,setNotice,setError,setData,displayError}) {
    if (!api) { setLoading(false); return; }
    try {
      const appearanceRead = appearanceUpdates.current.read();
      const usageRead = usageUpdates.read();
      const chatRead = chatUpdates.read();
      const state = await api.invoke('bootstrap', {compact:isDesktop,conversationId:selectedRef.current,...windowFlag(),have:dataRef.current?.conversations?.some(chat=>chat.id===selectedRef.current&&chat.messagesLoaded!==false)===true});
      const reconcileUsage = usageUpdates.snapshot(state.usage, usageRead);
      const reconcileChats = chatUpdates.bootstrap(state, chatRead);
      if (pendingModelPreferences.current) state.settings = { ...state.settings, modelPreferences: pendingModelPreferences.current };
      const reconcileSettings = appearanceUpdates.current.snapshot(state.settings, appearanceRead);
      const nextRuns = reconcileChats.runs(runsRef.current); runsRef.current = nextRuns; setRuns(nextRuns);
      if (state.queues) setQueues(state.queues);
      if (Array.isArray(state.connectorForms)) setConnectorForms(state.connectorForms);
      if (Array.isArray(state.approvals)) setApprovals(state.approvals); if (Array.isArray(state.titlesPending)) setTitlesPending(state.titlesPending);
      if (state.updateNotice?.status === 'installed' || state.providerNotice) setNotice([state.updateNotice?.status === 'installed' && 'Exomina was updated to the new build.', state.providerNotice].filter(Boolean).join(' ')); else if (state.updateNotice) setError(`The update was not installed. ${state.updateNotice.message || ''}`.trim());
      // Keep chats changed since this read and newer accepted details.
      const selectedId = selectedRef.current;
      setData(previous => ({...previous,...state,usage:reconcileUsage(previous.usage),settings:reconcileSettings(previous.settings),conversations:reconcileChats.conversations(previous.conversations,nextRuns,selectedId)}));
    }
    catch (err) { setError(displayError(err)); }
    finally { setLoading(false); }
}

export function createSettingsActions({api,act,appearanceUpdates,appearanceSaves,modelPreferenceSaves,pendingModelPreferences,setData,setError,refresh,displayError}) {
  async function saveSettings(patch) { return act('settings', () => saveSettingsPatch(patch)); }
  async function saveSettingsPatch(patch) {
    const appearanceRead = appearanceUpdates.current.read();
    const next = await api.invoke('settings.save', patch);
    const reconcileSettings = appearanceUpdates.current.snapshot(next, appearanceRead);
    setData(previous => ({ ...previous, settings: reconcileSettings(previous.settings) }));
  }
  async function saveSpellcheck(patch) {
    return act('settings', async () => {
      const appearanceRead = appearanceUpdates.current.read();
      const next = await api.invoke('settings.save', { spellcheck: patch });
      const state = await api.invoke('bootstrap');
      const reconcileSettings = appearanceUpdates.current.snapshot(next, appearanceRead);
      setData(previous => ({ ...previous, settings: reconcileSettings(previous.settings), spellcheck: state.spellcheck }));
    });
  }
  async function saveModelPreferences(modelPreferences) {
    pendingModelPreferences.current = modelPreferences;
    setData(previous => ({ ...previous, settings: { ...previous.settings, modelPreferences } }));
    const task = modelPreferenceSaves.current.catch(() => {}).then(() => api.invoke('settings.save', { modelPreferences }));
    modelPreferenceSaves.current = task;
    try {
      const next = await task;
      if (pendingModelPreferences.current === modelPreferences) { pendingModelPreferences.current = null; setData(previous => ({ ...previous, settings: { ...previous.settings, modelPreferences: next.modelPreferences } })); }
    } catch (err) {
      if (pendingModelPreferences.current === modelPreferences) { pendingModelPreferences.current = null; setError(displayError(err)); refresh(); }
    }
  }
  async function saveAppearance(patch) {
    const update = appearanceUpdates.current.begin(patch);
    const preview = appearanceUpdates.current.preview();
    setData(previous => ({ ...previous, settings: { ...previous.settings, appearance: preview } }));
    if (!api) { appearanceUpdates.current.finish(update, preview); return; }
    // Preserve patch order while keeping the live controls available.
    const task = appearanceSaves.current.catch(() => {}).then(() => api.invoke('settings.save', { appearance: update.patch }));
    appearanceSaves.current = task;
    try {
      const next = await task;
      const appearance = appearanceUpdates.current.finish(update, next.appearance);
      setData(previous => ({ ...previous, settings: { ...previous.settings, appearance } }));
    } catch (err) {
      const appearance = appearanceUpdates.current.finish(update);
      setData(previous => ({ ...previous, settings: { ...previous.settings, appearance } }));
      setError(displayError(err));
      refresh();
    }
  }
  async function saveSounds(sounds) {
    setData(previous => ({ ...previous, settings: { ...previous.settings, sounds } }));
    const appearanceRead = appearanceUpdates.current.read();
    try { const next = await api.invoke('settings.save', { sounds }); const reconcileSettings = appearanceUpdates.current.snapshot(next, appearanceRead); setData(previous => ({ ...previous, settings: { ...reconcileSettings(previous.settings), sounds: previous.settings.sounds } })); }
    catch (err) { setError(displayError(err)); refresh(); }
  }
  return {saveSettings,saveSettingsPatch,saveSpellcheck,saveModelPreferences,saveAppearance,saveSounds};
}
