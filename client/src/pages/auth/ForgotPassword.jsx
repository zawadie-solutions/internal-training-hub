import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import Icon from '../../components/Icon.jsx';
import AuthLayout, {
  FormError, FormHeader, Logo, SubmitButton, inputClass, labelClass, primaryLinkClass,
} from './AuthLayout.jsx';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentMessage, setSentMessage] = useState('');

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api('/auth/reset-request', { method: 'POST', body: { email } });
      setSentMessage(result?.message ?? 'If an account exists for that address, we have sent a reset link.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (sentMessage) {
    return (
      <AuthLayout>
        <div className="text-center">
          <Logo className="mx-auto mb-6" />
          <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto mb-4">
            <Icon name="mail" className="!text-2xl" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mb-2">Check your email</h1>

          <div className="p-4 bg-emerald-50/60 rounded-xl border border-emerald-200/80 mb-6 text-left" role="status">
            <p className="text-sm font-semibold text-emerald-950 leading-relaxed">{sentMessage}</p>
            <p className="text-xs text-emerald-800 mt-2">
              The link will remain active for 1 hour. If you do not see it in your inbox, check your spam or quarantine folder.
            </p>
          </div>

          <p className="text-xs text-slate-600 mb-6">
            Did not receive the email or having trouble? Please contact your team lead or administrator.
          </p>

          <div className="space-y-3">
            <Link to="/login" className={primaryLinkClass}>Return to Log in</Link>
            <button
              type="button"
              onClick={() => { setSentMessage(''); setEmail(''); }}
              className="w-full py-2.5 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-semibold rounded-[8px] transition-all"
            >
              Try another email address
            </button>
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <FormHeader title="Reset password" subtitle="Enter your organization email to receive reset instructions" />

      <form className="space-y-5" onSubmit={onSubmit}>
        <FormError>{error}</FormError>

        <div>
          <label htmlFor="reset-email" className={`${labelClass} mb-2`}>Work Email Address</label>
          <input
            type="email"
            id="reset-email"
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            placeholder="e.g. elena.rostova@zawadie.internal"
            className={inputClass}
            required
          />
        </div>

        <div className="pt-2">
          <SubmitButton busy={busy} busyText="Sending…">Send password reset link</SubmitButton>
        </div>

        <div className="text-center pt-2">
          <Link to="/login" className="text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center justify-center gap-1.5">
            <Icon name="arrow_back" className="!text-sm" />
            <span>Back to Log in</span>
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
