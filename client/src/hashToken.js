let captured = null;

/**
 * Invite and reset links carry their token after "#", which browsers never send to the server.
 * Read it once and remove it from the address bar. Safe to call twice (React StrictMode does).
 */
export function takeHashToken() {
  const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (value) {
    captured = value;
    window.history.replaceState(null, '', window.location.pathname);
  }
  return captured;
}
