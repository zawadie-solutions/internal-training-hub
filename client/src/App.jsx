import { useCallback, useEffect, useState } from 'react';

export default function App() {
  const [health, setHealth] = useState({ loading: true });

  const load = useCallback(() => {
    setHealth({ loading: true });
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setHealth({ data }))
      .catch(() => setHealth({ failed: true }));
  }, []);
  useEffect(() => { load(); }, [load]);

  const ok = health.data?.status === 'ok';

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="flex items-center gap-3 bg-surface p-4 lg:block">
        <img src="/logo.png" alt="Zawadie Solutions" className="h-8 w-auto" />
        <p className="font-bold lg:mt-3">Internal Training Hub</p>
      </aside>
      <main className="mx-auto w-full max-w-[1080px] p-4 lg:p-8">
        <h1 className="text-[28px] font-bold">Setting up</h1>
        <section className="mt-6 rounded-md border border-line bg-surface p-6" aria-live="polite">
          {health.loading && <p>Checking the system…</p>}
          {health.failed && <p className="text-danger">The server could not be reached.</p>}
          {health.data && <p className={ok ? 'text-success' : 'text-danger'}>{ok ? 'All systems are working.' : 'The database is not available.'}</p>}
          {!health.loading && !ok && (
            <button type="button" onClick={load} className="mt-4 rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white">
              Try again
            </button>
          )}
        </section>
      </main>
    </div>
  );
}
