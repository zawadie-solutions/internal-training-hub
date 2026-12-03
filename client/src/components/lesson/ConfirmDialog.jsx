import { useState } from 'react';
import Dialog from '../Dialog.jsx';
import { dangerButton, primaryButton, secondaryButton } from '../ui.js';

/**
 * Asks before something that cannot be undone. `onConfirm` does the work and throws on failure (the message is
 * shown in the dialog); on success the caller closes the dialog. Focus starts on Cancel.
 */
export default function ConfirmDialog({ title, confirmLabel, busyLabel, danger = true, onConfirm, onClose, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <div className="space-y-4">
        {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
        <div className="space-y-2">{children}</div>
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <button type="button" data-autofocus onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="button" onClick={confirm} disabled={busy} className={danger ? dangerButton : primaryButton}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
