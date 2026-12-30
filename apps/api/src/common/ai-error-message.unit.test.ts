import { describe, expect, it } from 'vitest';
import { isRecoverableAIFailure, userFacingAIFailureMessage } from './ai-error-message';

describe('userFacingAIFailureMessage', () => {
  it('maps provider rate limits and outages to safe actionable copy', () => {
    expect(
      userFacingAIFailureMessage(
        new Error('AI provider (tokenrouter) HTTP 429: {"error":{"message":"Too many requests"}}'),
      ),
    ).toBe('The AI provider is temporarily rate-limited. Please wait a moment and retry.');
    expect(userFacingAIFailureMessage(new Error('AI provider HTTP 503: overloaded'))).toBe(
      'The AI provider is temporarily unavailable. Please retry shortly.',
    );
    expect(userFacingAIFailureMessage(new Error('Request timed out'))).toBe(
      'The request timed out. Please retry.',
    );
    expect(userFacingAIFailureMessage(new Error('Unexpected internal failure'))).toBe(
      'Research failed. Please retry.',
    );
    expect(userFacingAIFailureMessage('HTTP 429 Too many requests')).toContain('rate-limited');
  });

  it('classifies recoverable provider and transient failures', () => {
    expect(isRecoverableAIFailure(new Error('AI provider (tokenrouter) HTTP 429'))).toBe(true);
    expect(isRecoverableAIFailure(new Error('AI provider returned empty message content.'))).toBe(
      true,
    );
    expect(isRecoverableAIFailure(new Error('AI provider returned non-JSON content.'))).toBe(true);
    expect(isRecoverableAIFailure(new Error('HTTP 503 Service Unavailable'))).toBe(true);
    expect(isRecoverableAIFailure(new Error('Invalid product URL'))).toBe(false);
  });
});
