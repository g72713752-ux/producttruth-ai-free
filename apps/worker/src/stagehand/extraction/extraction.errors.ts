export type ExtractionErrorCode =
  | 'BROWSER_START_FAILED'
  | 'BROWSER_DISCONNECTED'
  | 'NAVIGATION_TIMEOUT'
  | 'INVALID_URL'
  | 'UNSUPPORTED_DOMAIN'
  | 'CAPTCHA_DETECTED'
  | 'ACCESS_DENIED'
  | 'LOGIN_REQUIRED'
  | 'CONSENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'UNSUPPORTED_PAGE_STRUCTURE'
  | 'EXTRACTION_VALIDATION_FAILED'
  | 'JOB_TIMEOUT'
  | 'JOB_CANCELLED'
  | 'QUOTA_EXHAUSTED'
  | 'MODEL_UNAVAILABLE';

const NON_RETRYABLE_CODES: ReadonlySet<ExtractionErrorCode> = new Set([
  'INVALID_URL',
  'UNSUPPORTED_DOMAIN',
  'CAPTCHA_DETECTED',
  'ACCESS_DENIED',
  'LOGIN_REQUIRED',
  'CONSENT_REQUIRED',
  'QUOTA_EXHAUSTED',
  'JOB_CANCELLED',
  'UNSUPPORTED_PAGE_STRUCTURE',
]);

export class StagehandExtractionError extends Error {
  readonly retryable: boolean;

  constructor(
    public readonly errorCode: ExtractionErrorCode,
    message: string,
    retryableOverride?: boolean,
  ) {
    super(message);
    this.name = 'StagehandExtractionError';
    this.retryable =
      retryableOverride !== undefined ? retryableOverride : !NON_RETRYABLE_CODES.has(errorCode);
  }
}

export function isRetryableExtractionError(error: unknown): boolean {
  if (error instanceof StagehandExtractionError) {
    return error.retryable;
  }
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (msg.includes('captcha') || msg.includes('access denied') || msg.includes('unsafe url')) {
    return false;
  }
  return (
    msg.includes('timeout') ||
    msg.includes('disconnected') ||
    msg.includes('target closed') ||
    msg.includes('econnreset')
  );
}
