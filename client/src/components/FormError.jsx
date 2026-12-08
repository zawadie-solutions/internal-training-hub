import { useEffect, useRef } from 'react';

/** Takes focus when it appears: the button that did the work was disabled meanwhile, and may be far below. */
function ErrorMessage({ children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.focus(); }, []);
  return <p ref={ref} tabIndex={-1} role="alert" className="break-words rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{children}</p>;
}

/** The error of a dialog's form or confirmation. Clear it before trying again, so it is focused and announced again. */
export default function FormError({ children }) {
  return children ? <ErrorMessage>{children}</ErrorMessage> : null;
}
