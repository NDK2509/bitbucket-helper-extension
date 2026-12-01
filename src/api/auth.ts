import type { CredentialSecret } from './types';

/** The single place that turns stored credentials into an Authorization header value. */
export function authorizationHeader(secret: CredentialSecret): string {
  if (secret.kind === 'bearer') {
    return `Bearer ${secret.token}`;
  }
  return `Basic ${Buffer.from(`${secret.email}:${secret.token}`, 'utf8').toString('base64')}`;
}
