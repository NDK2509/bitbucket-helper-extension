/**
 * Defence in depth for log lines: strips Authorization-style values. Callers must
 * still avoid passing secrets, comment bodies or code to the logger.
 */
export function redactSecrets(text: string, knownSecrets: readonly string[] = []): string {
  let result = text.replace(/\b(Basic|Bearer)\s+[A-Za-z0-9+/=._~-]{6,}/gi, '$1 [redacted]');
  for (const secret of knownSecrets) {
    if (secret.length >= 6) {
      result = result.split(secret).join('[redacted]');
    }
  }
  return result;
}
