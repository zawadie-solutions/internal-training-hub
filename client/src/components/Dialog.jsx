import { useEffect, useRef } from 'react';
import Icon from './Icon.jsx';

/** Native modal dialog: traps focus, closes on Escape. Focus returns to the opener when it closes. */
export default function Dialog({ title, onClose, children }) {
  const ref = useRef(null);
  const opener = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!opener.current) opener.current = document.activeElement;
    if (!dialog.open) dialog.showModal();
    // Start on the first field (or the element marked data-autofocus), not on the Close button.
    (dialog.querySelector('[data-autofocus]') ?? dialog.querySelector('input, select, textarea'))?.focus();
    return () => {
      // No dialog.close() here: unmounting removes the element (and its modal state), and calling
      // close() would fire onClose again, which breaks React StrictMode's extra effect run in dev.
      const back = opener.current;
      // The opener may have been replaced by a reload; the caller can also restore focus itself.
      if (back && back.isConnected && typeof back.focus === 'function') back.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      aria-labelledby="dialog-title"
      className="m-auto w-[min(32rem,calc(100%-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/40"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line px-6 py-4">
        <h2 id="dialog-title" className="min-w-0 break-words text-lg font-bold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="shrink-0 rounded-sm p-1 hover:bg-surface-low">
          <Icon name="close" />
        </button>
      </div>
      <div className="max-h-[70vh] overflow-y-auto p-6">{children}</div>
    </dialog>
  );
}
