import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { clearHashToken, takeHashToken } from '../../hashToken.js';
import Icon from '../../components/Icon.jsx';
import AuthLayout, {
  FormError, FormHeader, Logo, MinHint, PasswordField, PasswordHint, SubmitButton,
  inputClass, labelClass, primaryLinkClass,
} from './AuthLayout.jsx';

const WIDTH = 'max-w-[460px]';

export default function AcceptInvite() {
  const [token] = useState(() => takeHashToken());
  // 'checking' | 'valid' | 'invalid' | 'done'
  const [phase, setPhase] = useState(token ? 'checking' : 'invalid');
  const [email, setEmail] = useState('');
  const [checkError, setCheckError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    api('/auth/token-check', { method: 'POST', body: { type: 'invite', token } })
      .then((result) => {
        if (cancelled) return;
        if (result?.valid) { setEmail(result.email); setPhase('valid'); } else setPhase('invalid');
      })
      .catch((err) => { if (!cancelled) setCheckError(err.message); });
    return () => { cancelled = true; };
  }, [token]);

  // A spent or dead token must not be offered again on a later visit.
  useEffect(() => {
    if (phase === 'invalid' || phase === 'done') clearHashToken();
  }, [phase]);

  async function onSubmit(event) {
    event.preventDefault();
    setError('');
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      await api('/auth/accept-invite', { method: 'POST', body: { token, name, password } });
      setPhase('done');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (checkError) {
    return (
      <AuthLayout width={WIDTH}>
        <div className="text-center" role="alert">
          <Logo className="mx-auto mb-6" />
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">We could not check your invitation</h1>
          <p className="text-sm text-slate-600">{checkError}</p>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'checking') {
    return (
      <AuthLayout width={WIDTH}>
        <div className="text-center" role="status" aria-live="polite">
          <Logo className="mx-auto mb-6" />
          <Icon name="progress_activity" className="animate-spin text-slate-600" />
          <p className="mt-2 text-sm text-slate-600">Checking your invitation…</p>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'invalid') {
    return (
      <AuthLayout width={WIDTH}>
        <div className="text-center">
          <Logo className="mx-auto mb-6" />
          <div className="w-12 h-12 rounded-full bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto mb-4">
            <Icon name="warning" className="!text-2xl" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">Invitation Invalid</h1>

          <div className="p-4 bg-amber-50/60 rounded-xl border border-amber-200/80 mb-6">
            <p className="text-sm font-semibold text-amber-900">This invite link has expired or was already used.</p>
            <p className="text-xs text-amber-800 mt-1.5 leading-relaxed">
              For security reasons, onboarding links expire after 72 hours or upon initial account completion.
            </p>
          </div>

          <p className="text-xs text-slate-600 mb-6 leading-relaxed">
            If you have already set up your password, please proceed directly to sign in. Otherwise, ask your team lead or administrator for a new invitation.
          </p>

          <Link to="/login" className={primaryLinkClass}>Go to Log in</Link>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'done') {
    return (
      <AuthLayout width={WIDTH}>
        <div className="text-center" role="status">
          <Logo className="mx-auto mb-6" />
          <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto mb-4">
            <Icon name="check" className="!text-2xl" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">Your account is ready</h1>
          <p className="text-sm text-slate-600 mb-6">Sign in with your email and the password you just chose.</p>
          <Link to="/login" className={primaryLinkClass}>Go to Log in</Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout width={WIDTH}>
      <FormHeader title="Complete your account" subtitle="Set up your profile to start your internal training" className="mb-6">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-100 text-rose-700 text-xs font-semibold mb-2">
          New Team Member Invite
        </div>
      </FormHeader>

      <div className="mb-6 p-3 bg-slate-50 rounded-[8px] border border-slate-200 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">Invited Email Address</p>
          <p className="text-sm font-semibold text-slate-900 font-mono break-all">{email}</p>
        </div>
        <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-medium rounded-full shrink-0">
          Verified
        </span>
      </div>

      <form className="space-y-4" onSubmit={onSubmit}>
        <FormError>{error}</FormError>

        <div>
          <label htmlFor="name" className={`${labelClass} mb-2`}>Full Name</label>
          <input
            type="text"
            id="name"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            placeholder="First and last name"
            className={inputClass}
            required
          />
        </div>

        <div>
          <PasswordField
            id="reg-password"
            label="New Password"
            hint={<MinHint />}
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            placeholder="Enter secure password"
          />
          <PasswordHint length={password.length} showTitle />
        </div>

        <PasswordField
          id="confirm-password"
          label="Confirm Password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          placeholder="Re-enter your password"
          toggle={false}
        />

        <div className="pt-3">
          <SubmitButton busy={busy} busyText="Activating…">Activate account &amp; proceed</SubmitButton>
        </div>
      </form>
    </AuthLayout>
  );
}
