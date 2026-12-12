import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataExportInfo, writeDataExportFile } from './data-export.mjs';
import { createLibraryBackup, verifyLibraryBackup, inspectLibraryBackup, restoreLibraryBackup } from './library-backup.mjs';
import { characterProfile } from './character-profile.mjs';
import { normalizePersonalization, extractSamples, sampleCorpus, stylePrompt } from './personalization.mjs';
import { normalizeAppearance } from './themes.mjs';
import { marketingSettings, styleProfile, draftPrompt, parseDrafts } from './marketing-loop.mjs';

export const DATA_IPC_METHODS = new Set([
  'data.export', 'data.backup', 'data.backupVerify', 'data.backupRestore',
  'character.export', 'character.import', 'style.chooseFiles', 'style.learn',
  'marketing.view', 'marketing.style', 'marketing.generate', 'marketing.edit',
  'marketing.approve', 'marketing.reject', 'marketing.posted',
]);

/** Handles data export/backup, character/style profiles, and optional marketing IPC routes. */
export async function handleDataIpc(method, payload, ctx) {
  const {
    app, store, active, window, dialog, emit, dataDir,
    memory, archive, chatMemory, chatMemoryTree, chatUploads, sharedSkills, assets,
    cloudClient, workspaceTools, pendingSamples, titles,
    isLibraryBackupActive, setLibraryBackupActive, marketingView, marketingQueue,
    backgroundAvailable, executeBackground, restartGuard,
  } = ctx;

  switch (method) {
    case 'data.export': {
      const info = dataExportInfo(payload);
      if (info.scope === 'chat' && store.conversation(payload.conversationId).private === true) {
        throw Error('Temporary chats cannot be exported. '
          + 'Copy text explicitly if you want to keep it.');
      }
      const result = await dialog.showSaveDialog(window, {
        title: 'Export from Exomina',
        defaultPath: info.filename,
        filters: [{
          name: info.format === 'markdown' ? 'Markdown' : 'JSON',
          extensions: [info.format === 'markdown' ? 'md' : 'json'],
        }],
      });
      if (result.canceled) {
        return {path: null};
      }
      return restartGuard.work(async () => {
        if (['chat', 'chats', 'all'].includes(info.scope)) {
          const chats = info.scope === 'chat'
            ? [store.conversation(payload.conversationId)]
            : store.state.conversations;
          for (const chat of chats) {
            await chatMemory.sync(chat);
          }
          await chatMemory.queue;
        }
        return writeDataExportFile(
          {store, memory, archive, chatMemoryTree}, payload, result.filePath,
        );
      });
    }
    case 'data.backup': {
      const checkReplies = () => {
        if (active.size) {
          throw Error('Finish or stop active replies before taking a library backup.');
        }
      };
      checkReplies();
      const choice = await dialog.showOpenDialog(window, {
        title: 'Choose where to save your private library backup',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (choice.canceled) {
        return {canceled: true};
      }
      const folder = await realpath(choice.filePaths[0]);
      await workspaceTools.excludePrivate(folder);
      return restartGuard.work(async () => {
        checkReplies();
        if (isLibraryBackupActive()) {
          throw Error('A library backup is being saved. Make this change after it finishes.');
        }
        setLibraryBackupActive(true);
        try {
          if (cloudClient?.running) {
            // Private Sync handles its own errors. Its local writes must settle.
            await Promise.allSettled([cloudClient.running]);
          }
          for (const chat of store.state.conversations) {
            await chatMemory.sync(chat);
          }
          await chatMemory.queue;
          await chatUploads.queue;
          await sharedSkills.queue;
          await store.save();
          return await createLibraryBackup({
            dataDir, folder, version: app.getVersion(), assets,
            state: structuredClone(store.state),
            uploads: structuredClone(chatUploads.records),
            skills: structuredClone(sharedSkills.state),
          });
        } finally {
          setLibraryBackupActive(false);
        }
      });
    }
    case 'data.backupVerify': {
      const source = await dialog.showOpenDialog(window, { title: 'Choose an Exomina backup folder to check', properties: ['openDirectory'] });
      if (source.canceled) return { canceled: true };
      await workspaceTools.excludePrivate(await realpath(source.filePaths[0]));
      return verifyLibraryBackup(source.filePaths[0]);
    }
    case 'data.backupRestore': {
      const source = await dialog.showOpenDialog(window, { title: 'Choose an Exomina backup folder containing manifest.json', properties: ['openDirectory'] });
      if (source.canceled) return { canceled: true };
      await workspaceTools.excludePrivate(await realpath(source.filePaths[0]));
      const preview = await inspectLibraryBackup(source.filePaths[0]);
      const destination = await dialog.showOpenDialog(window, { title: 'Choose where to create the restored library', properties: ['openDirectory', 'createDirectory'] });
      if (destination.canceled) return { canceled: true };
      const folder = await realpath(destination.filePaths[0]);
      await workspaceTools.excludePrivate(folder);
      const confirm = await dialog.showMessageBox(window, { type: 'question', buttons: ['Cancel', 'Restore separate library'], defaultId: 0, cancelId: 0, message: 'Restore this library into a new folder?', detail: `${preview.manifest.counts.chats} chats, ${preview.manifest.counts.messages} messages, ${preview.manifest.counts.attachments} attachments.\nDestination: ${folder}\n\nYour current library stays available. The restored library requires provider sign-in and project folders to be selected again. Permissions reset to Ask; scheduled and note work remain paused. Open its launcher to use it.` });
      if (confirm.response !== 1) return { canceled: true };
      return restoreLibraryBackup({ folder: source.filePaths[0], destination: folder, executable: app.getPath('exe'), expectedReceipt: preview.receipt });
    }
    case 'character.export': {
      const soul = normalizePersonalization(store.state.settings.personalization).soul;
      const appearance = { ...store.state.settings.appearance };
      if (appearance.companionAvatar === 'artwork') {
        appearance.companionAvatar = 'fox';
        appearance.companionArtwork = null;
      }
      const profile = characterProfile({ format: 'exomina-character', version: 1, name: soul.name, essence: soul.essence, appearance, voice: store.state.settings.voice });
      const choice = await dialog.showSaveDialog(window, { title: 'Export character profile', defaultPath: 'Exomina-character.json', filters: [{ name: 'Character profile', extensions: ['json'] }] });
      if (choice.canceled) return { canceled: true };
      await workspaceTools.excludePrivate(await realpath(path.dirname(choice.filePath)));
      await writeFile(choice.filePath, JSON.stringify(profile, null, 2), 'utf8');
      return { path: choice.filePath };
    }
    case 'character.import': {
      const choice = await dialog.showOpenDialog(window, { title: 'Choose an Exomina character profile', properties: ['openFile'], filters: [{ name: 'Character profile', extensions: ['json'] }] });
      if (choice.canceled) return { canceled: true };
      const file = choice.filePaths[0];
      await workspaceTools.excludePrivate(await realpath(file));
      if ((await stat(file)).size > 65536) throw Error('Character profiles must be at most 64 KB.');
      const profile = characterProfile(JSON.parse(await readFile(file, 'utf8')));
      const confirm = await dialog.showMessageBox(window, { type: 'question', buttons: ['Cancel', 'Use character'], defaultId: 0, cancelId: 0, message: 'Use ' + profile.name + ' as your character?', detail: profile.essence + '\n\nUpdates the shared character, companion appearance and voice settings. Existing learned observations remain.' });
      if (confirm.response !== 1) return { canceled: true };
      const current = normalizePersonalization(store.state.settings.personalization);
      current.soul = { ...current.soul, name: profile.name, essence: profile.essence };
      store.state.settings.personalization = normalizePersonalization(current);
      store.state.settings.appearance = normalizeAppearance({ ...store.state.settings.appearance, ...profile.appearance });
      store.state.settings.voice = profile.voice;
      await store.save();
      emit({ type: 'state.changed' });
      return { applied: true, name: profile.name };
    }
    case 'style.chooseFiles': {
      const result = await dialog.showOpenDialog(window, { title: 'Choose samples of your writing', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Writing samples', extensions: ['txt', 'md', 'markdown', 'eml', 'mbox', 'json'] }, { name: 'All files', extensions: ['*'] }] });
      if (result.canceled) return { token: null, files: [] };
      const files = [];
      for (const file of result.filePaths.slice(0, 40)) {
        const info = await stat(file);
        if (info.size > 50 * 1024 * 1024) {
          files.push({ name: path.basename(file), error: 'Larger than 50 MB' });
          continue;
        }
        files.push({ name: path.basename(file), text: await readFile(file, 'utf8') });
      }
      const token = randomUUID();
      pendingSamples.set(token, files);
      setTimeout(() => pendingSamples.delete(token), 30 * 60 * 1000);
      return { token, files: files.map(item => ({ name: item.name, characters: item.text?.length || 0, error: item.error })) };
    }
    case 'style.learn': {
      const author = typeof payload.author === 'string' ? payload.author.slice(0, 200) : '';
      const files = payload.token ? pendingSamples.get(payload.token) || [] : [];
      const sources = [], samples = [];
      if (typeof payload.pasted === 'string' && payload.pasted.trim()) {
        samples.push(payload.pasted.slice(0, 60000));
        sources.push({ name: 'Pasted text', kind: 'text', characters: Math.min(60000, payload.pasted.length) });
      }
      for (const file of files.filter(item => item.text)) {
        const found = extractSamples(file, { author });
        if (found.length) {
          samples.push(...found);
          sources.push({ name: file.name, kind: file.name.split('.').pop(), characters: found.join('').length });
        }
      }
      const corpus = sampleCorpus(samples);
      if (!corpus.length) throw Error(author ? 'No writing by that name or address was found in the samples.' : 'Add some of your own writing first (at least a few sentences).');
      if (!titles) throw Error('Connect an AI first; it distils the samples into a style guide.');
      const guide = String(await titles.askAny(stylePrompt(corpus, { appliesTo: payload.appliesTo }), { preferred: store.state.settings.provider }) || '').trim();
      if (!guide) throw Error('No connected AI could analyse the samples. Try again, or write the style guide yourself.');
      const current = normalizePersonalization(store.state.settings.personalization);
      const style = { id: payload.styleId || randomUUID(), name: payload.name, appliesTo: payload.appliesTo, enabled: true, guide, sources, updatedAt: new Date().toISOString() };
      current.styles = [...current.styles.filter(item => item.id !== style.id), style];
      store.state.settings.personalization = normalizePersonalization(current);
      await store.save();
      emit({ type: 'state.changed' });
      if (payload.token) pendingSamples.delete(payload.token);
      return store.state.settings.personalization;
    }
    case 'marketing.view':
      return marketingView();
    case 'marketing.style': {
      const profile = styleProfile(String(payload.samples || ''));
      store.state.marketingStyle = profile;
      await store.save();
      return marketingView();
    }
    case 'marketing.generate': {
      const settings = marketingSettings(store.state.settings.marketing);
      if (!settings.enabled) throw Error('Turn on the marketing helper first.');
      if (!settings.provider || !backgroundAvailable({ provider: settings.provider })) throw Error('Choose a connected AI with available usage and a free chat slot.');
      const channel = String(payload.channel || settings.channels[0] || '');
      if (!settings.channels.includes(channel)) throw Error('Choose one of your enabled channels.');
      const notes = String(payload.releaseNotes || '').trim();
      if (notes.length < 20) throw Error('Paste the release notes to base the drafts on.');
      const result = await executeBackground({ provider: settings.provider, model: 'auto', prompt: draftPrompt({ brief: settings.brief, style: store.state.marketingStyle, releaseNotes: notes, channel, count: 3 }) + (marketingQueue().feedback().length ? ['', 'Earlier drafts the user judged (liked=false means rejected, avoid that style):', ''].join(String.fromCharCode(10)) + JSON.stringify(marketingQueue().feedback()) : '') });
      if (result.error) throw Error(result.error);
      await marketingQueue().add(channel, parseDrafts(result.text, channel), notes.slice(0, 80));
      return marketingView();
    }
    case 'marketing.edit':
      await marketingQueue().edit(String(payload.id), payload.text);
      return marketingView();
    case 'marketing.approve':
      await marketingQueue().approve(String(payload.id));
      return marketingView();
    case 'marketing.reject':
      await marketingQueue().reject(String(payload.id));
      return marketingView();
    case 'marketing.posted':
      await marketingQueue().markPosted(String(payload.id));
      return marketingView();
    default:
      throw Error('Unknown data method: ' + method);
  }
}
