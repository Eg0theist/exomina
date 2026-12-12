import React, { useLayoutEffect, useRef } from 'react';
import './modal.css';

/** A conditionally mounted modal. Callers retain ownership of data and dismissal policy. */
export default function Modal({ children, className = '', onClose, dismissible = true, dismissOnBackdrop = false, initialFocus, ...props }) {
  const dialog = useRef(null), outsidePress = useRef(false);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node.isConnected && !node.open) node.showModal();
    initialFocus?.current?.focus({ preventScroll: true });
    // Cleanup also runs during StrictMode's probe; never dispatch an application close.
    return () => { if (node.open) node.close(); };
  }, []);
  const outside = event => {
    const node = dialog.current, bounds = node.getBoundingClientRect();
    return event.target === node && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom);
  };
  return <dialog {...props} ref={dialog} className={`modal context-modal ${className}`.trim()}
    onCancel={event => { event.preventDefault(); if (dismissible) onClose(); }}
    onKeyDown={event => event.stopPropagation()}
    onPointerDown={event => { outsidePress.current = event.button === 0 && outside(event); }}
    onPointerUp={event => {
      const dismiss = outsidePress.current && event.button === 0 && outside(event);
      outsidePress.current = false;
      if (dismissOnBackdrop && dismissible && dismiss) onClose();
    }}
    onPointerCancel={() => { outsidePress.current = false; }}>
    {children}
  </dialog>;
}
