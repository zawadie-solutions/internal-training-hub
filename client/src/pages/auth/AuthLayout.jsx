import { useState } from 'react';
import Icon from '../../components/Icon.jsx';

/* The sign-in screens are built as exported (slate palette, exported wording), so they use
   Tailwind's own classes here rather than the theme tokens. */

export const labelClass = 'block text-xs font-semibold text-slate-700 uppercase tracking-wider';
export const inputClass =
  'w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-[8px] text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#E51A5A] focus:border-transparent transition-all';
export const primaryButtonClass =
  'w-full py-3 px-4 bg-[#E51A5A] hover:bg-[#C8134C] text-white text-sm font-semibold rounded-[8px] shadow-sm hover:shadow transition-all flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed';
export const primaryLinkClass =
  'w-full py-2.5 px-4 bg-[#E51A5A] hover:bg-[#C8134C] text-white text-sm font-semibold rounded-[8px] shadow-sm hover:shadow transition-all block text-center';
export const secondaryLinkClass =
  'w-full py-2.5 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-semibold rounded-[8px] transition-all block text-center';

/** Page background, centred card and footer shared by the four sign-in screens. */
export default function AuthLayout({ children, width = 'max-w-[440px]' }) {
  return (
    <div className="min-h-screen flex flex-col justify-between items-center p-6 bg-[#F8FAFC] text-[#1E293B]">
      <div aria-hidden="true" />
      <main className={`w-full ${width} my-auto`}>
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 md:p-10">{children}</div>
      </main>
      <footer className="w-full text-center py-4">
        <p className="text-xs text-slate-500">© Zawadie Solutions Hub • Internal Training Portal • Confidential &amp; Proprietary</p>
      </footer>
    </div>
  );
}

/** The logo is taller than wide: fix the height and let the width follow. */
export function Logo({ className = 'mb-4' }) {
  return (
    <div className={`w-14 h-14 flex items-center justify-center ${className}`}>
      <img src="/logo.png" alt="Zawadie Logo" className="h-12 w-auto object-contain" />
    </div>
  );
}

/** Logo, title and subtitle at the top of a form card. */
export function FormHeader({ title, subtitle, children, className = 'mb-8' }) {
  return (
    <div className={`flex flex-col items-center text-center ${className}`}>
      <Logo />
      {children}
      <h1 className="text-2xl font-bold text-slate-900 tracking-tight">{title}</h1>
      <p className="text-sm text-slate-600 mt-1">{subtitle}</p>
    </div>
  );
}

/** Password input with a Show/Hide toggle. */
export function PasswordField({ id, label, hint, value, onChange, autoComplete, placeholder, toggle = true }) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <div className="flex justify-between items-center gap-2 mb-2">
        <label htmlFor={id} className={labelClass}>{label}</label>
        {hint}
      </div>
      <div className="relative">
        <input
          type={shown ? 'text' : 'password'}
          id={id}
          name={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          className={`${inputClass} ${toggle ? 'pr-16' : ''}`}
          required
        />
        {toggle && (
          <button
            type="button"
            aria-label={shown ? 'Hide password' : 'Show password'}
            onClick={() => setShown((s) => !s)}
            className="absolute inset-y-0 right-0 px-3.5 flex items-center text-slate-600 hover:text-slate-900 transition-colors"
          >
            <span className="text-xs font-semibold uppercase tracking-wider">{shown ? 'Hide' : 'Show'}</span>
          </button>
        )}
      </div>
    </div>
  );
}

/** Live length check under a new-password field. Status is given in words as well as the icon. */
export function PasswordHint({ length, showTitle = false }) {
  const met = length >= 12;
  return (
    <div className="mt-2.5 p-3 rounded-[8px] bg-slate-50 border border-slate-200 space-y-1.5">
      {showTitle && <p className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">Password Requirements</p>}
      <div className={`flex items-center gap-2 text-xs font-medium ${met ? 'text-emerald-700' : 'text-slate-700'}`}>
        <Icon name={met ? 'check' : 'radio_button_unchecked'} className={`!text-base ${met ? 'text-emerald-600' : 'text-slate-500'}`} />
        <span>
          At least 12 characters ({length} entered{met ? ', requirement met' : ', not yet enough'})
        </span>
      </div>
    </div>
  );
}

export const MinHint = () => <span className="text-xs text-slate-600 shrink-0">Min. 12 characters</span>;

/** An error in words, announced to screen readers. */
export function FormError({ children }) {
  if (!children) return null;
  return (
    <div className="p-3.5 rounded-[8px] bg-rose-50 border border-rose-200 flex items-start gap-3 text-rose-800" role="alert">
      <Icon name="warning" className="shrink-0 mt-0.5" />
      <div className="text-xs font-semibold leading-relaxed">{children}</div>
    </div>
  );
}

export function SubmitButton({ busy, busyText, children }) {
  return (
    <button type="submit" disabled={busy} className={primaryButtonClass}>
      <span>{busy ? busyText : children}</span>
      {!busy && <Icon name="arrow_forward" className="!text-base" />}
    </button>
  );
}
