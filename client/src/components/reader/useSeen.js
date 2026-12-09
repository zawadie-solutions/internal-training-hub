import { useEffect, useState } from 'react';

/**
 * Whether the element given the returned ref is on screen, or within `rootMargin` of it. The ref is a callback ref,
 * so an element that appears later is observed too. `once`: stays true after the first time.
 * The observer is disconnected when the element goes or the component unmounts.
 */
export function useSeen({ rootMargin = '0px', once = false } = {}) {
  const [element, setElement] = useState(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!element) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setSeen(true);
        if (once) observer.disconnect();
      } else if (!once) {
        setSeen(false);
      }
    }, { rootMargin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, rootMargin, once]);
  return [setElement, seen];
}
