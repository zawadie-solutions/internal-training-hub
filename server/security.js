import { createHmac, randomBytes } from 'node:crypto';

/** 256 bits of randomness, safe in a URL. */
export const newToken = () => randomBytes(32).toString('base64url');

/** What the database stores instead of a token or session ID. Useless without the secret. */
export const hashToken = (secret, token) => createHmac('sha256', secret).update(token).digest('hex');
