import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import AuthLayout, { FormError, FormHeader, PasswordField, SubmitButton, inputClass, labelClass } from './AuthLayout.jsx';

export default function Login() {
  const { status, signIn, reload } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (status === 'signedIn') return <Navigate to="/" replace />;

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signIn(email, password);
      navigate(location.state?.from ?? '/', { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <FormHeader title="Zawadie Internal Training Hub" subtitle="Sign in to access your assigned training modules" />

      {status === 'error' && (
        <div role="alert" className="mb-5 rounded-[8px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p>The server could not be reached, so we could not check whether you are already signed in.</p>
          <button type="button" onClick={reload} className="mt-2 font-semibold underline">Try again</button>
        </div>
      )}

      <form className="space-y-5" onSubmit={onSubmit}>
        <FormError>{error}</FormError>

        <div>
          <label htmlFor="email" className={`${labelClass} mb-2`}>Work Email</label>
          <input
            type="email"
            id="email"
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            placeholder="name@zawadie.internal"
            className={`${inputClass} ${error ? '!border-rose-300' : ''}`}
            required
          />
        </div>

        <PasswordField
          id="password"
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          hint={
            <Link to="/reset" className="text-xs font-semibold text-[#E51A5A] hover:text-[#C8134C] transition-colors">
              Forgot password?
            </Link>
          }
        />

        <div className="pt-2">
          <SubmitButton busy={busy} busyText="Signing in…">Log in</SubmitButton>
        </div>
      </form>

      <div className="mt-8 pt-6 border-t border-slate-100 text-center">
        <p className="text-xs text-slate-600 leading-relaxed">
          Authorized personnel only. Access is granted via team lead invitation. Accounts cannot be created publicly.
        </p>
      </div>
    </AuthLayout>
  );
}
