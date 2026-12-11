import { smallButton } from './ui.js';

/**
 * Said when a background refresh failed: the page keeps what it has (useLearnPage).
 * `saved` (optional): what has just been saved, said first, so that the person knows it is not lost.
 */
export default function RefreshProblem({ message, onRetry, saved }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-800">
      <p className="min-w-0 break-words">{saved && <>{saved} </>}This page could not be updated, so some progress shown may be out of date. {message}</p>
      <button type="button" onClick={onRetry} className={smallButton}>Update page</button>
    </div>
  );
}
