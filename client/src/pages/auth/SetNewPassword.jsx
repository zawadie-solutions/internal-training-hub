import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { clearHashToken, takeHashToken } from '../../hashToken.js';
import Icon from '../../components/Icon.jsx';
import AuthLayout, {
  FormError, FormHeader, Logo, MinHint, PasswordField, PasswordHint, SubmitButton,
  primaryLinkClass, secondaryLinkClass,
} from './AuthLayout.jsx';

export default function SetNewPassword() {
  const [token] = useState(() => takeHashToken());
  // 'checking' | 'valid' | 'invalid' | 'done'
  const [phase, setPhase] = useState(token ? 'checking' : 'invalid');
  const [checkError, setCheckError] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    api('/auth/token-check', { method: 'POST', body: { type: 'reset', token } })
      .then((result) => { if (!cancelled) setPhase(result?.valid ? 'valid' : 'invalid'); })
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
      await api('/auth/reset', { method: 'POST', body: { token, password } });
      setPhase('done');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (checkError) {
    return (
      <AuthLayout>
        <div className="text-center" role="alert">
          <Logo className="mx-auto mb-6" />
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">We could not check your link</h1>
          <p className="text-sm text-slate-600">{checkError}</p>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'checking') {
    return (
      <AuthLayout>
        <div className="text-center" role="status" aria-live="polite">
          <Logo className="mx-auto mb-6" />
          <Icon name="progress_activity" className="animate-spin text-slate-600" />
          <p className="mt-2 text-sm text-slate-600">Checking your link…</p>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'invalid') {
    return (
      <AuthLayout>
        <div className="text-center">
          <Logo className="mx-auto mb-6" />
          <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center mx-auto mb-4">
            <Icon name="error" className="!text-2xl" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">Reset link expired</h1>

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 mb-6 text-left">
            <p className="text-sm font-semibold text-slate-800">This password reset link is invalid or has expired.</p>
            <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
              Reset links expire after 1 hour to protect company data. If you still need to reset your password, please request a new link below.
            </p>
          </div>

          <div className="space-y-3">
            <Link to="/reset" className={primaryLinkClass}>Request new reset link</Link>
            <Link to="/login" className={secondaryLinkClass}>Back to Log in</Link>
          </div>
        </div>
      </AuthLayout>
    );
  }

  if (phase === 'done') {
    return (
      <AuthLayout>
        <div className="text-center" role="status">
          <Logo className="mx-auto mb-6" />
          <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto mb-4">
            <Icon name="check" className="!text-2xl" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">Password changed</h1>
          <p className="text-sm text-slate-600 mb-6">Sign in with your new password.</p>
          <Link to="/login" className={primaryLinkClass}>Go to Log in</Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <FormHeader title="Set a new password" subtitle="Create a new password for your account" className="mb-6" />

      <form className="space-y-4" onSubmit={onSubmit}>
        <FormError>{error}</FormError>

        <div>
          <PasswordField
            id="new-password"
            label="New Password"
            hint={<MinHint />}
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            placeholder="Enter new password"
          />
          <PasswordHint length={password.length} />
        </div>

        <PasswordField
          id="confirm-new-password"
          label="Confirm New Password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          placeholder="Re-enter new password"
          toggle={false}
        />

        <div className="pt-2">
          <SubmitButton busy={busy} busyText="Saving…">Reset password</SubmitButton>
        </div>
      </form>
    </AuthLayout>
  );
}
