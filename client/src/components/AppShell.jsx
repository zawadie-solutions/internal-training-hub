import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useMatch, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { loadOpenQuestions, useOpenQuestions } from '../openQuestions.js';
import { ROLE_WORDS } from '../roles.js';
import Icon from './Icon.jsx';

const GROUPS = [
  { label: 'Learn', items: [{ to: '/', label: 'Dashboard', icon: 'dashboard', end: true }, { to: '/courses', label: 'Courses', icon: 'school' }, { to: '/teams', label: 'Teams', icon: 'groups' }] },
  { label: 'Leads and admins', roles: ['admin', 'team_lead'], items: [{ to: '/manage', label: 'Media Hub', icon: 'video_library' }, { to: '/assignments', label: 'Assignments', icon: 'assignment_ind' }, { to: '/progress', label: 'Analytics', icon: 'monitoring' }, { to: '/questions', label: 'Questions', icon: 'contact_support', questions: true }] },
  { label: 'Administration', roles: ['admin'], items: [{ to: '/settings/people', label: 'People', icon: 'badge' }, { to: '/settings/ai-usage', label: 'AI usage', icon: 'smart_toy' }] },
];

const linkBase = 'flex items-center gap-3 rounded-sm border-l-4 px-3 py-2 text-sm';
const linkClass = ({ isActive }) =>
  `${linkBase} ${isActive ? 'border-ink bg-primary-fill font-bold text-white' : 'border-transparent font-medium text-ink-soft hover:bg-surface-high hover:text-ink'}`;

export default function AppShell() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuButton = useRef(null);
  const sidebar = useRef(null);
  const leadOrAdmin = user.role === 'admin' || user.role === 'team_lead';
  const questions = useOpenQuestions();
  // The learner lesson page has three columns from 1280 px, so it may use more of a wide screen.
  const wide = useMatch('/lessons/:lessonId');

  // The Questions entry and its open count (C4), shown only once the server has let this person see the list.
  // Asked again when the tab comes back into view.
  useEffect(() => {
    if (!leadOrAdmin) return undefined;
    loadOpenQuestions(user.id);
    const onVisible = () => { if (document.visibilityState === 'visible') loadOpenQuestions(user.id); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [leadOrAdmin, user.id]);

  function close() {
    setOpen(false);
    menuButton.current?.focus();
  }

  // While the slide-over is open: Escape closes it, Tab stays inside it.
  useEffect(() => {
    if (!open) return undefined;
    sidebar.current?.querySelector('a, button')?.focus();
    function onKey(event) {
      if (event.key === 'Escape') { close(); return; }
      if (event.key !== 'Tab') return;
      const focusable = sidebar.current?.querySelectorAll('a, button');
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // Leaving the slide-over by resizing to desktop must not leave it "open" for later.
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)');
    const onChange = (e) => { if (e.matches) setOpen(false); };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  async function onSignOut() {
    try {
      await signOut();
    } catch {
      // The page is signed out locally either way; go to the sign-in screen.
    }
    navigate('/login', { replace: true });
  }

  return (
    <div className="min-h-screen bg-page">
      <a href="#main" className="sr-only z-[60] rounded-sm bg-surface px-4 py-2 font-semibold text-primary focus:not-sr-only focus:fixed focus:left-2 focus:top-2">
        Skip to content
      </a>

      {open && <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={close} aria-hidden="true" />}

      <aside
        id="sidebar"
        ref={sidebar}
        aria-label="Main"
        className={`${open ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-50 w-60 max-w-[85vw] flex-col overflow-y-auto border-r border-line bg-surface lg:flex`}
      >
        <div className="flex items-center gap-3 px-4 py-4">
          <img src="/logo.png" alt="" className="h-10 w-auto object-contain" />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="font-bold">Zawadie</div>
            <div className="text-xs font-semibold text-primary">Internal Training Hub</div>
          </div>
          <button type="button" onClick={close} aria-label="Close menu" className="rounded-sm p-1 hover:bg-surface-low lg:hidden">
            <Icon name="close" />
          </button>
        </div>
        <nav className="flex-1 px-2 pb-4">
          {GROUPS.filter((g) => !g.roles || g.roles.includes(user.role)).map((group) => (
            <div key={group.label} className="mt-4">
              <h2 className="px-3 pb-1 text-xs font-bold uppercase tracking-wider text-ink-soft">{group.label}</h2>
              <ul className="space-y-1">
                {group.items.filter((item) => !item.questions || (leadOrAdmin && questions.allowed && questions.userId === user.id)).map((item) => (
                  <li key={item.to}>
                    <NavLink to={item.to} end={item.end} className={linkClass} onClick={() => { if (open) close(); }}>
                      <Icon name={item.icon} />
                      {item.label}
                      {item.questions && questions.count > 0 && (
                        <span className="ml-auto rounded-full border border-line bg-surface px-2 text-xs font-bold text-ink">
                          <span className="sr-only">, </span>{questions.count}<span className="sr-only"> open</span>
                        </span>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      <div className="lg:pl-60">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-surface px-4 lg:px-8">
          <button
            type="button"
            ref={menuButton}
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls="sidebar"
            className="flex items-center gap-2 rounded-sm border border-line px-3 py-2 font-semibold hover:bg-surface-low lg:hidden"
          >
            <Icon name="menu" />
            Menu
          </button>
          <div className="ml-auto flex min-w-0 items-center gap-3">
            <div className="min-w-0 text-right leading-tight">
              <div className="truncate font-semibold">{user.name || user.email}</div>
              <div className="text-xs text-ink-soft">{ROLE_WORDS[user.role]}</div>
            </div>
            <button type="button" onClick={onSignOut} className="shrink-0 rounded-sm border border-line px-3 py-2 font-semibold hover:bg-surface-low">
              Sign out
            </button>
          </div>
        </header>
        <main id="main" tabIndex={-1} className={`mx-auto w-full ${wide ? 'max-w-[1600px]' : 'max-w-[1080px]'} p-4 focus:outline-none lg:p-8`}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
