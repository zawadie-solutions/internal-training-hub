let csrfToken = null;
let onUnauthorized = () => {};

export const setCsrfToken = (token) => { csrfToken = token; };
export const setUnauthorizedHandler = (handler) => { onUnauthorized = handler; };

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.data = data; // the parsed error body, for answers that carry more than a message (publish problems)
  }
}

/**
 * JSON in, JSON out. Throws ApiError with a message that is safe to show.
 * `keepalive` lets a request finish after the page has closed.
 */
export function api(path, { method = 'GET', body, keepalive } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return request(path, method, headers, body === undefined ? undefined : JSON.stringify(body), keepalive);
}

/**
 * FormData in, JSON out (file uploads). No Content-Type is set: the browser adds it with the multipart boundary.
 * The CSRF header is still sent.
 */
export function upload(path, formData, { method = 'POST' } = {}) {
  return request(path, method, {}, formData);
}

/**
 * A file's bytes, as an ArrayBuffer (the SOP reader). `url` is the full address. Fails like api(): an ApiError with a
 * message that is safe to show, and a 401 ends the session.
 */
export async function fetchBytes(url, { headers = {}, signal } = {}) {
  let res;
  try {
    res = await fetch(url, { headers, credentials: 'same-origin', signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    if (res.status === 401) onUnauthorized();
    throw new ApiError(res.status, data?.error ?? 'Something went wrong. Try again shortly.', data);
  }
  try {
    return await res.arrayBuffer();
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
}

async function request(path, method, headers, body, keepalive) {
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, credentials: 'same-origin', body, keepalive });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }

  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // A 401 anywhere except sign-in itself means the session ended.
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();
    throw new ApiError(res.status, data?.error ?? 'Something went wrong. Try again shortly.', data);
  }
  return data;
}
