/**
 * Converts low-level provider/network failures into safe, actionable user copy.
 * Raw provider responses and credentials are never surfaced to the browser.
 */
export function userFacingAIFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/HTTP\s*429|too many requests|rate.?limit/i.test(message)) {
    return 'The AI provider is temporarily rate-limited. Please wait a moment and retry.';
  }
  if (/HTTP\s*5\d\d|service unavailable|overloaded|bad gateway|gateway timeout/i.test(message)) {
    return 'The AI provider is temporarily unavailable. Please retry shortly.';
  }
  if (/timed out|timeout/i.test(message)) {
    return 'The request timed out. Please retry.';
  }
  return 'Research failed. Please retry.';
}

export function isRecoverableAIFailure(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : '';
  return /HTTP\s*429|too many requests|rate.?limit|HTTP\s*5\d\d|temporarily unavailable|service unavailable|overloaded|bad gateway|gateway timeout|timed out|timeout|fetch failed|econnreset|network|empty message content|non-json content|invalid response json/i.test(
    message,
  );
}
