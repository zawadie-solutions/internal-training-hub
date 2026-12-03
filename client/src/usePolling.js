import { useEffect, useRef } from 'react';

/** Calls load() every `ms` while `active` is true; stops when it turns false or the page unmounts. */
export function usePolling(load, active, ms = 5000) {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (!active) return undefined;
    const id = setInterval(() => latest.current(), ms);
    return () => clearInterval(id);
  }, [active, ms]);
}
