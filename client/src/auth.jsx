import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, ApiError, setCsrfToken, setUnauthorizedHandler } from './api.js';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, teams: [] });

  const signedOut = useCallback(() => {
    setCsrfToken(null);
    setState({ status: 'signedOut', user: null, teams: [] });
  }, []);

  const reload = useCallback(async () => {
    // Only the first load shows 'loading'; a reload mid-session keeps the user and the shell mounted.
    setState((s) => (s.status === 'signedIn' ? s : { ...s, status: 'loading' }));
    try {
      const me = await api('/auth/me');
      setCsrfToken(me.csrfToken);
      setState({ status: 'signedIn', user: me.user, teams: me.teams });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) signedOut();
      else setState((s) => (s.status === 'signedIn' ? s : { status: 'error', user: null, teams: [] }));
    }
  }, [signedOut]);

  useEffect(() => {
    setUnauthorizedHandler(signedOut);
    reload();
  }, [reload, signedOut]);

  const signIn = useCallback(async (email, password) => {
    const result = await api('/auth/login', { method: 'POST', body: { email, password } });
    setCsrfToken(result.csrfToken);
    const me = await api('/auth/me');
    setState({ status: 'signedIn', user: me.user, teams: me.teams });
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      signedOut();
    }
  }, [signedOut]);

  const value = useMemo(() => ({ ...state, signIn, signOut, reload }), [state, signIn, signOut, reload]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
