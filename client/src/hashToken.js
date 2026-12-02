let captured = null; // { token, path }

/**
 * Invite and reset links carry their token after "#", which browsers never send to the server.
 * Read it once and remove it from the address bar. Safe to call twice (React StrictMode does).
 * A captured token is only returned on the path it was captured on, so an invite token is never
 * offered to /reset or the other way round.
 */
export function takeHashToken() {
  const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (value) {
    captured = { token: value, path: window.location.pathname };
    window.history.replaceState(null, '', window.location.pathname);
  }
  return captured && captured.path === window.location.pathname ? captured.token : null;
}

/** Forget the token once it is spent or known to be dead. */
export function clearHashToken() {
  captured = null;
}
