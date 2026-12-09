import { useEffect, useRef, useState } from 'react';

/**
 * Marking SOPs as read (FR-PRG-02). `onRead(material)` saves the mark and rejects if it could not.
 * A saved mark shows at once, without waiting for the page to be fetched again.
 */
export function useReadMarks(onRead) {
  const [marked, setMarked] = useState(() => new Set());
  const [saving, setSaving] = useState(() => new Set());
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const [focusId, setFocusId] = useState(null);
  const buttons = useRef(new Map());
  const marks = useRef(new Map());

  useEffect(() => {
    if (focusId === null) return;
    marks.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId]);

  const toggled = (id, on) => (old) => {
    const next = new Set(old);
    if (on) next.add(id); else next.delete(id);
    return next;
  };

  async function mark(material) {
    if (saving.has(material.id)) return;
    setSaving(toggled(material.id, true));
    setSaid(''); // emptied first, so that the same words are announced again
    setError('');
    try {
      await onRead(material);
      // The button is about to go: take focus along, unless the person has already moved elsewhere.
      const at = document.activeElement;
      if (at === document.body || at === buttons.current.get(material.id)) setFocusId(material.id);
      setMarked(toggled(material.id, true));
      setSaid('Marked as read');
    } catch (err) {
      setError(`${material.originalName} was not marked as read. ${err.message}`);
    } finally {
      setSaving(toggled(material.id, false));
    }
  }

  const keep = (map, id) => (node) => { if (node) map.current.set(id, node); else map.current.delete(id); };
  return { marked, saving, said, say: setSaid, error, mark, buttonRef: (id) => keep(buttons, id), markRef: (id) => keep(marks, id) };
}
