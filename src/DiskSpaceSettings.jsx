import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { api } from './transport.js';

const GIB = 1024 ** 3, MIB = 1024 ** 2;
export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${Math.round(bytes / MIB)} MB`;
  return bytes > 0 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '0 KB';
}
const message = failure => (failure.message || String(failure)).replace(/^Error invoking remote method '[^']+': Error: /, '');

function cleanupMessage(done) {
  if (!done) return 'Detailed result is unavailable. Check disk space and try Clean up now again.';
  const maintenance = done.maintenance, partial = maintenance?.partial?.length > 0;
  const temporaryFailures = done.temporaryRemovalFailures || 0, backupFailures = done.backupRemovalFailures || 0;
  const leftoverFailures = (done.scratch?.removalFailures || 0) + (done.build?.removalFailures || 0);
  const failed = temporaryFailures > 0 || backupFailures > 0 || leftoverFailures > 0;
  const lines = [done.removed > 0 ? `Removed ${done.removed} disposable ${done.removed === 1 ? 'item' : 'items'}.` : partial ? 'Some disposable items were partly removed.' : failed ? 'Some disposable items could not be fully removed.' : 'No disposable items were removed.'];
  if (done.removed > 0 && partial) lines.push('Some other disposable items were partly removed.');
  if (done.bytes > 0) lines.push(`File sizes total ${formatSize(done.bytes)}; disk space recovered may differ.`);
  if (temporaryFailures > 0) lines.push(`${temporaryFailures} temporary removal ${temporaryFailures === 1 ? 'attempt' : 'attempts'} failed. Parts may have been removed; that uncertain progress is not included in the totals.`);
  if (backupFailures > 0) lines.push(`${backupFailures} file-backup removal ${backupFailures === 1 ? 'attempt' : 'attempts'} failed.`);
  if (leftoverFailures > 0) lines.push(`${leftoverFailures} test or build folder removal ${leftoverFailures === 1 ? 'attempt' : 'attempts'} failed. Parts may have been removed; that uncertain progress is not included in the totals.`);
  let incomplete = failed;
  if (done.temporarySkipped) lines.push('Temporary files were kept because a terminal or command is running.');
  else if (done.temporaryComplete === false) { lines.push('Temporary-file cleanup was incomplete.'); incomplete = true; }
  if (done.backupsComplete === false) { lines.push('File-backup cleanup was incomplete.'); incomplete = true; }
  if (done.scratch?.complete === false) { lines.push('Test-folder cleanup was incomplete.'); incomplete = true; }
  if (done.build?.error) { lines.push('Build-output cleanup could not finish.'); incomplete = true; }
  else if (done.build?.complete === false) { lines.push('Build-output cleanup was incomplete.'); incomplete = true; }
  if (maintenance?.error) { lines.push('App test-data cleanup could not finish.'); incomplete = true; }
  else if (maintenance?.complete === false || partial) { lines.push('App test-data cleanup was incomplete.'); incomplete = true; }
  if (incomplete) lines.push('You can try Clean up now again.');
  return lines.join(' ');
}

export default function DiskSpaceSettings() {
  const [status, setStatus] = useState(null);
  const [usage, setUsage] = useState(null);
  const [archive, setArchive] = useState(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    api.invoke('disk.status').then(value => { if (mounted.current) setStatus(value); }).catch(failure => { if (mounted.current) setError(message(failure)); });
    return () => { mounted.current = false; };
  }, []);
  async function measure() {
    setPending('usage'); setError('');
    try { const value = await api.invoke('disk.usage'); if (mounted.current) setUsage(value); }
    catch (failure) { if (mounted.current) setError(message(failure)); }
    finally { if (mounted.current) setPending(''); }
  }
  async function cleanup() {
    setPending('cleanup'); setError(''); setResult('');
    try {
      const value = await api.invoke('disk.cleanup');
      if (!mounted.current) return;
      setStatus(value);
      setResult(cleanupMessage(value.lastCleanup));
      if (usage) setUsage(await api.invoke('disk.usage'));
    } catch (failure) { if (mounted.current) setError(message(failure)); }
    finally { if (mounted.current) setPending(''); }
  }
  async function reviewArchive() {
    setPending('archive'); setError('');
    try { const value = await api.invoke('disk.archivePreview'); if (mounted.current) setArchive(value); }
    catch (failure) { if (mounted.current) setError(message(failure)); }
    finally { if (mounted.current) setPending(''); }
  }
  const warning = status?.level === 'critical' ? 'Your drive is almost full. Exomina may fail to save new work until you free up space.' : status?.level === 'low' ? 'Your drive is getting full. Large downloads may be refused.' : '';
  return <div className="settings-row disk-space-row"><div>
    <strong>Disk space</strong>
    <p>{status?.freeBytes == null ? 'Checking free space…' : `${formatSize(status.freeBytes)} free where Exomina keeps your data.`} Temporary files unused for 7 days and file backups older than 90 days are removed automatically, as are older backups beyond 1 GB. Leftover Exomina test folders, and the package folder of a local build that is already installed, go after a day unused. Chats, notes, sign-ins and project files are never removed.</p>
    {warning && <p role="alert" className="inline-error">{warning}</p>}
    {usage && <ul className="disk-space-folders">{usage.folders.filter(folder => folder.bytes > 0 || folder.complete === false).map(folder => <li key={folder.name}><span>{folder.label}</span> <span>{folder.complete === false ? (folder.bytes > 0 ? `Partial: ${formatSize(folder.bytes)}` : 'Not measured') : formatSize(folder.bytes)}</span></li>)}</ul>}
    {usage && !usage.complete && <p>Some folders could not be fully measured because of scan limits or read errors. Sizes may be low.</p>}
    {archive && <div className="workspace-archive-preview" role="status"><strong>Large workspace items to review</strong><p>{archive.entries.length ? 'These items may be worth keeping on another drive. Size and age do not establish that a project is finished. Nothing has been moved.' : 'No items above 256 MB were found in the measured part of this workspace.'}</p>{archive.entries.length > 0 && <ul className="disk-space-folders">{archive.entries.map(entry => <li key={entry.name}><span>{entry.name}{!entry.complete ? ' (at least)' : ''}</span><span>{formatSize(entry.bytes)}</span></li>)}</ul>}{!archive.complete && <p>This is a bounded preview. Hidden folders, links and private app folders are excluded; some sizes may be low.</p>}<p>Automatic archiving and retrieval are not enabled. They need a chosen destination, verified copies and recovery when the drive is disconnected.</p></div>}
    {result && <p role="status">{result}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div><div className="settings-row-actions">
    <button type="button" className="secondary-button" disabled={!!pending} onClick={measure}>{pending === 'usage' && <LoaderCircle size={14} className="spin" />}Show what uses space</button>
    <button type="button" className="secondary-button" disabled={!!pending} onClick={cleanup}>{pending === 'cleanup' && <LoaderCircle size={14} className="spin" />}Clean up now</button>
    <button type="button" className="secondary-button" disabled={!!pending} onClick={reviewArchive}>{pending === 'archive' && <LoaderCircle size={14} className="spin" />}Review large workspace items</button>
  </div></div>;
}
