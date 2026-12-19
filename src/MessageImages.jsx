import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, Image as ImageIcon, LoaderCircle, Maximize2, MessageSquarePlus, RefreshCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from './transport.js';
import { mediaAttachment, mediaBlob } from './image-assets.js';
import { normalizeImageBox } from '../desktop/inline-annotations.mjs';
import './message-images.css';

const message = error => String(error?.message || 'The media could not be loaded.').replace(/^Error invoking remote method '[^']+': Error: /, '');
const formatBytes = bytes => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function ImageLightbox({ images, activeIndex, mediaMap, onNavigate, onClose }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const [actualSize, setActualSize] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const [saveError, setSaveError] = useState('');
  const item = images[activeIndex];
  const media = item ? mediaMap[item.key] : null;

  useLayoutEffect(() => {
    const node = dialogRef.current;
    if (node?.isConnected && !node.open) {
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
    }
    closeRef.current?.focus({ preventScroll: true });
    return () => { if (node?.open) node.close(); };
  }, []);

  useEffect(() => {
    setActualSize(false);
    setSaved('');
    setSaveError('');
  }, [activeIndex, item?.key]);

  if (!item || !media?.url) return null;
  const total = images.length;
  const hasMultiple = total > 1;
  const format = item.attachment.mimeType?.replace(/^image\//, '').toUpperCase() || 'IMAGE';
  const details = [
    hasMultiple ? `Image ${activeIndex + 1} of ${total}` : `Image ${item.index + 1}`,
    media.width && media.height ? `${media.width} × ${media.height}` : '',
    format,
    Number.isFinite(item.attachment.bytes) ? formatBytes(item.attachment.bytes) : '',
  ].filter(Boolean).join(' · ');

  const step = delta => {
    if (!hasMultiple) return;
    for (let offset = 1; offset <= total; offset++) {
      const next = (activeIndex + delta * offset + total) % total;
      if (mediaMap[images[next].key]?.url) { onNavigate(next); return; }
    }
  };

  async function save() {
    setSaving(true); setSaveError(''); setSaved('');
    try {
      const result = await api.invoke('asset.save', { id: item.attachment.id });
      if (result.path) setSaved(`Saved to ${result.path}`);
      else if (result.downloaded) setSaved(`Downloaded ${result.filename}`);
    } catch (failure) { setSaveError(message(failure)); }
    finally { setSaving(false); }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className="image-lightbox"
      aria-label={`Full-size image ${activeIndex + 1}${hasMultiple ? ` of ${total}` : ''}`}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
        else if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
        else if (event.key === '+' || event.key === '=' || event.key === '0') { event.preventDefault(); setActualSize(v => !v); }
      }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="image-lightbox-shell" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        <header className="image-lightbox-bar">
          <span className="image-lightbox-meta">{details}</span>
          <div className="image-lightbox-actions">
            <button type="button" className="image-lightbox-btn" aria-pressed={actualSize} onClick={() => setActualSize(v => !v)}>
              {actualSize ? <ZoomOut size={15} /> : <ZoomIn size={15} />}
              <span>{actualSize ? 'Fit to screen' : 'Actual size'}</span>
            </button>
            <button type="button" className="image-lightbox-btn" disabled={saving} onClick={save}>
              {saving ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
              <span>{saving ? 'Saving…' : 'Save image'}</span>
            </button>
            <button ref={closeRef} type="button" className="image-lightbox-btn image-lightbox-close" aria-label="Close full-size image" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>
        <div
          className={`image-lightbox-stage ${actualSize ? 'is-actual' : ''}`}
          onClick={event => { if (event.target === event.currentTarget) onClose(); }}
        >
          {hasMultiple && <button type="button" className="image-lightbox-nav prev" aria-label="Previous image" onClick={() => step(-1)}><ChevronLeft size={22} /></button>}
          <img
            src={media.url}
            alt={`Full-size image ${item.index + 1}`}
            className={actualSize ? 'is-actual' : ''}
            title={actualSize ? 'Click to fit to screen' : 'Click to view actual size (100%)'}
            onClick={() => setActualSize(v => !v)}
          />
          {hasMultiple && <button type="button" className="image-lightbox-nav next" aria-label="Next image" onClick={() => step(1)}><ChevronRight size={22} /></button>}
        </div>
        {(saved || saveError) && <div className={`image-lightbox-status ${saveError ? 'is-error' : ''}`} role={saveError ? 'alert' : 'status'}>{saveError || saved}</div>}
      </div>
    </dialog>,
    document.body,
  );
}

function MessageImage({ attachment, index, itemKey, onAnnotate, onMediaReady, onOpenFullSize }) {
  const isVideo = attachment.kind === 'video', label = isVideo ? 'Video' : 'Image';
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  const [annotating, setAnnotating] = useState(false);
  const [dragStart, setDragStart] = useState(null);
  const [box, setBox] = useState(null);
  const [note, setNote] = useState('');
  const stageRef = useRef(null);
  useEffect(() => {
    let canceled = false, objectUrl;
    setUrl(''); setError(''); setSaved(''); setSaveError('');
    onMediaReady?.(itemKey, null);
    (async () => {
      try {
        const metadata = mediaAttachment(attachment);
        const result = await api.invoke('asset.read', { id: metadata.id });
        if (canceled) return;
        const blob = await mediaBlob(result, metadata);
        if (canceled) return;
        objectUrl = URL.createObjectURL(blob); setUrl(objectUrl);
        if (!isVideo) onMediaReady?.(itemKey, { url: objectUrl, width: 0, height: 0 });
      } catch (failure) { if (!canceled) setError(message(failure)); }
    })();
    return () => { canceled = true; onMediaReady?.(itemKey, null); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.id, attachment.sha256, attachment.mimeType, attachment.bytes, attempt, itemKey, isVideo, onMediaReady]);
  async function save() {
    setSaving(true); setSaveError(''); setSaved('');
    try {
      const result = await api.invoke('asset.save', { id: attachment.id });
      if (result.path) setSaved(`Saved to ${result.path}`);
      else if (result.downloaded) setSaved(`Downloaded ${result.filename}`);
    } catch (failure) { setSaveError(message(failure)); }
    finally { setSaving(false); }
  }
  const pointPct = event => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)),
    };
  };
  const onPointerDown = event => {
    if (!annotating || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const pt = pointPct(event);
    setDragStart(pt);
    setBox({ x: pt.x, y: pt.y, w: 1, h: 1 });
  };
  const onPointerMove = event => {
    if (!annotating || !dragStart || !event.isPrimary) return;
    const pt = pointPct(event);
    setBox({
      x: Math.min(dragStart.x, pt.x),
      y: Math.min(dragStart.y, pt.y),
      w: Math.max(1, Math.abs(pt.x - dragStart.x)),
      h: Math.max(1, Math.abs(pt.y - dragStart.y)),
    });
  };
  const onPointerUp = event => {
    if (!event.isPrimary) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    setDragStart(null);
  };
  const submitAnnotation = event => {
    event.preventDefault();
    if (!note.trim()) return;
    onAnnotate?.({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'image',
      imageId: attachment.id || '',
      imageIndex: index,
      label: `${label} ${index + 1}`,
      box: normalizeImageBox(box || { x: 10, y: 10, w: 80, h: 80 }),
      note: note.trim(),
    });
    setNote('');
    setBox(null);
    setAnnotating(false);
  };
  return <figure className="message-image" aria-label={`${label} ${index + 1}`}>
    {error ? <div className="image-placeholder image-failure"><ImageIcon size={24} /><p role="alert">{error}</p><button className="text-button" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14} />Retry {label.toLowerCase()}</button></div>
      : url ? isVideo?<video src={url} controls preload="metadata" playsInline aria-label={`Generated video ${index+1}`} onError={()=>{setError('This video could not be played. Try loading it again.');setUrl('');}}/>
        : annotating
          ? <div ref={stageRef} className="image-annotate-stage" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
              <img src={url} alt={`Image ${index + 1} attached to this message`} draggable={false} decoding="async" />
              {box && <div className="image-annotate-rect" style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.w}%`, height: `${box.h}%` }} />}
            </div>
          : <button type="button" className="message-image-trigger" aria-label={`Open image ${index + 1} full size`} title="Click to view full size" onClick={() => onOpenFullSize?.(itemKey)}>
              <img
                src={url}
                alt={`Image ${index + 1} attached to this message`}
                decoding="async"
                onLoad={event => onMediaReady?.(itemKey, { url, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                onError={() => { setError('This image could not be displayed. Try loading it again.'); setUrl(''); onMediaReady?.(itemKey, null); }}
              />
              <span className="message-image-expand" aria-hidden="true"><Maximize2 size={14} /></span>
            </button>
        : <div className="image-placeholder" role="status"><LoaderCircle className="spin" size={22} /><span>Loading {label.toLowerCase()}…</span></div>}
    <figcaption><span>{attachment.mimeType?.replace(/^(image|video)\//, '').toUpperCase() || label.toUpperCase()}{Number.isFinite(attachment.bytes) ? ` · ${formatBytes(attachment.bytes)}` : ''}</span><span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>{!isVideo && url && !error && onAnnotate && <button type="button" className="text-button" onClick={() => { setAnnotating(v => !v); setBox(null); }}><MessageSquarePlus size={14} />{annotating ? 'Cancel markup' : 'Annotate'}</button>}<button className="text-button" disabled={!url || !!error || saving} onClick={save}>{saving ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}{saving ? 'Saving…' : `Save ${label.toLowerCase()}`}</button></span></figcaption>
    {annotating && <form className="inline-annotate-box" onSubmit={submitAnnotation}>
      <small>{box ? `Selected region: x=${Math.round(box.x)}% y=${Math.round(box.y)}% (${Math.round(box.w)}×${Math.round(box.h)}%)` : 'Drag over the image to mark a region (or leave unmarked for the whole image).'}</small>
      <textarea rows={2} maxLength={1000} aria-label="Image region note" placeholder="Describe what to change in this region…" value={note} onChange={e => setNote(e.target.value)} />
      <div className="inline-annotate-actions">
        <button type="button" className="text-button" onClick={() => { setAnnotating(false); setBox(null); setNote(''); }}>Cancel</button>
        <button type="submit" className="primary-button small" disabled={!note.trim()}>Keep markup</button>
      </div>
    </form>}
    {saved && <p className="image-save-status" role="status">{saved}</p>}
    {saveError && <p className="image-save-error" role="alert">{saveError}</p>}
  </figure>;
}

export default function MessageImages({ attachments, onAnnotate, onLightboxChange, layout = 'default' }) {
  const mediaItems = Array.isArray(attachments)
    ? attachments.filter(item => ['image', 'video'].includes(item?.kind)).map((attachment, index) => ({ attachment, index, key: `${attachment.id || 'idx'}-${index}` }))
    : [];
  const imageItems = mediaItems.filter(item => item.attachment.kind === 'image');
  const [mediaMap, setMediaMap] = useState({});
  const [activeKey, setActiveKey] = useState(null);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const activeIndex = activeKey ? imageItems.findIndex(item => item.key === activeKey) : -1;
  const lightboxOpen = activeIndex >= 0 && Boolean(mediaMap[activeKey]?.url);

  useEffect(() => {
    onLightboxChange?.(lightboxOpen);
    return () => { if (lightboxOpen) onLightboxChange?.(false); };
  }, [lightboxOpen, onLightboxChange]);

  const handleMediaReady = useCallback((key, info) => {
    setMediaMap(previous => {
      if (!info) {
        if (!previous[key]) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      }
      const existing = previous[key];
      if (existing && existing.url === info.url && existing.width === info.width && existing.height === info.height) return previous;
      return { ...previous, [key]: info };
    });
  }, []);

  const openFullSize = useCallback(key => { setActiveKey(key); }, []);
  const closeLightbox = useCallback(() => { setActiveKey(null); }, []);
  const navigateLightbox = useCallback(index => {
    const target = imageItems[index];
    if (target) setActiveKey(target.key);
  }, [imageItems]);

  if (!mediaItems.length) return null;
  const isRail = layout === 'rail';
  const gallery = (
    <div className={`message-images${isRail ? ` is-rail${mediaItems.length >= 4 ? ' is-grid' : ''}` : ''}`}>
      {mediaItems.map(({ attachment, index, key }) => (
        <MessageImage
          key={attachment.id || index}
          attachment={attachment}
          index={index}
          itemKey={key}
          onAnnotate={onAnnotate}
          onMediaReady={handleMediaReady}
          onOpenFullSize={openFullSize}
        />
      ))}
    </div>
  );
  return <>
    {isRail ? (
      <aside className={`message-media-rail${railCollapsed ? ' is-collapsed' : ''}`} aria-label={`Task media (${mediaItems.length})`}>
        <div className="message-media-rail-head">
          <span className="message-media-rail-title">
            <ImageIcon size={13} aria-hidden="true" />
            <span>Media ({mediaItems.length})</span>
          </span>
          <button
            type="button"
            className="text-button message-media-rail-toggle"
            aria-expanded={!railCollapsed}
            onClick={() => setRailCollapsed(v => !v)}
          >
            {railCollapsed ? 'Show' : 'Hide'}
          </button>
        </div>
        {!railCollapsed && gallery}
      </aside>
    ) : gallery}
    {lightboxOpen && (
      <ImageLightbox
        images={imageItems}
        activeIndex={activeIndex}
        mediaMap={mediaMap}
        onNavigate={navigateLightbox}
        onClose={closeLightbox}
      />
    )}
  </>;
}
