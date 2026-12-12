import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import useComposerSize from './useComposerSize.js';

function useDraft(store, draftKey, presence = false) {
  const subscribe = useCallback(callback => store.subscribe(draftKey, callback), [store, draftKey]);
  const snapshot = useCallback(() => presence ? !!store.get(draftKey).trim() : store.get(draftKey), [store, draftKey, presence]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function DraftPresence({ store, draftKey, children }) {
  return children(useDraft(store, draftKey, true));
}

export default function ComposerDraft({ store, draftKey, composerRef, children }) {
  const draft = useDraft(store, draftKey);
  const size = useComposerSize(composerRef, draft);
  return children(draft, size);
}

export const ATTACHMENT_FEEDBACK_ID = 'composer-attachment-feedback';

export function useComposerAttachmentFeedback(store) {
  const [current, setCurrent] = useState(null);
  const key = current?.key, text = current?.text;
  useEffect(() => {
    if (key === undefined) return;
    const clearEditedNotice = () => {
      if (store.get(key) !== text) {
        setCurrent(notice => notice?.key === key && notice.text === text ? null : notice);
      }
    };
    const unsubscribe = store.subscribe(key, clearEditedNotice);
    clearEditedNotice();
    return unsubscribe;
  }, [key, text, store]);

  function report(key, skipped) {
    const text = store.get(key);
    setCurrent(notice => {
      const previous = notice?.key === key && notice.text === text ? notice : null;
      return {
        key,
        text,
        skipped: skipped ?? previous?.skipped ?? 0,
        sendBlocked: skipped === undefined || !!previous?.sendBlocked,
      };
    });
  }

  function clear(key) {
    setCurrent(notice => notice?.key === key ? null : notice);
  }

  return { current, report, clear };
}

export function ComposerAttachmentStatus({ feedback, uploading }) {
  let message = '';
  if (feedback?.sendBlocked) message = 'Send was blocked. ';
  if (feedback?.skipped) {
    const singular = feedback.skipped === 1;
    message += singular ? '1 file was skipped. ' : `${feedback.skipped} files were skipped. `;
    const files = singular ? 'it' : 'them';
    message += uploading
      ? `Add ${files} again once preparation finishes.`
      : `Add ${files} again to include ${files}.`;
  } else if (feedback?.sendBlocked) {
    message += uploading
      ? 'Wait for attachment preparation to finish, then try again.'
      : 'Review the attachments and try again.';
  }

  return <div role="status" aria-atomic="true">
    {uploading && <div className="attachment-uploading">Adding attachments...</div>}
    {message && <div className="attachment-feedback" id={ATTACHMENT_FEEDBACK_ID}>{message}</div>}
  </div>;
}
