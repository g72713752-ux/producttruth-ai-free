const SENSITIVE_QUERY_KEYS =
  /^(token|key|api_?key|secret|auth|authorization|sig|signature|session|session_?id|cookie|password|passwd|credential|access_?token|refresh_?token|code|state|pf_rd_r|qid|ref_?)$/i;

export function redactSensitiveUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.username = '';
    parsed.password = '';
    for (const [key] of Array.from(parsed.searchParams.entries())) {
      if (SENSITIVE_QUERY_KEYS.test(key) || /secret|token|key|auth/i.test(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/([?&][^=]*(?:token|key|secret|auth)[^=]*=)[^&\s]+/gi, '$1[REDACTED]');
  }
}

export function redactSensitiveText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/(wss?:\/\/[^\s"'`]+devtools\/browser\/[^\s"'`]+)/gi, '[REDACTED_CDP_ENDPOINT]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, '[REDACTED_KEY]')
    .replace(/((?:cookie|x-api-key)\s*[:=]\s*)[^\s\r\n;]+/gi, '$1[REDACTED]')
    .replace(/(authorization\s*[:=]\s*)(?!Bearer\s+\[REDACTED\])[^\s\r\n;]+/gi, '$1[REDACTED]');
}
