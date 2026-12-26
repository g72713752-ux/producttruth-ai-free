import { describe, expect, it } from 'vitest';
import {
  completedStatusText,
  getToolStatus,
  MAX_STATUS_TEXT_LENGTH,
  sanitizeStatusText,
  statusForStep,
  statusEventText,
} from './agent-status.service';

describe('AgentStatusService', () => {
  it('maps tools to safe user-facing phases and display names', () => {
    expect(getToolStatus('web_search')).toMatchObject({
      phase: 'search',
      label: 'Searching the web...',
      displayName: 'Web Search',
    });
    expect(getToolStatus('analyze_product').label).toBe('Analyzing the product...');
    expect(getToolStatus('some_unknown_tool')).toMatchObject({
      phase: 'execute',
      label: 'Executing your tools...',
      displayName: 'Tool Operation',
    });
  });

  it('maps workflow steps and labels without exposing technical details', () => {
    expect(statusForStep('CONTEXT_LOADING')).toEqual({
      phase: 'understand',
      text: 'Understanding your request...',
    });
    expect(statusForStep('PLANNING')).toEqual({
      phase: 'plan',
      text: 'Planning the best approach...',
    });
    expect(statusForStep('TOOL_EXECUTION', 'Searching 12 nonempty lines')).toEqual({
      phase: 'file',
      text: 'Analyzing your uploaded file...',
    });
    expect(statusForStep('TOOL_EXECUTION', 'Retrieving synthetic records · amazon')).toEqual({
      phase: 'retrieve',
      text: 'Reading relevant reviews...',
    });
    expect(statusForStep('UNKNOWN_STATE')).toEqual({
      phase: 'execute',
      text: 'Working on your request...',
    });
  });

  it('sanitizes dynamic text, strips credentials/URLs, and enforces the 50-char cap', () => {
    const sanitized = sanitizeStatusText(
      'Searching https://example.com/secret with hf_abc123 and 123e4567-e89b-12d3-a456-426614174000\nnow',
    );
    expect(sanitized).not.toContain('https://');
    expect(sanitized).not.toContain('hf_abc123');
    expect(sanitized).not.toContain('123e4567');
    expect(sanitized).not.toContain('\n');
    expect(sanitizeStatusText('x'.repeat(200)).length).toBeLessThanOrEqual(MAX_STATUS_TEXT_LENGTH);
    expect(sanitizeStatusText('   ')).toBe('Working on your request...');
  });

  it('provides consistent completion and failure copy', () => {
    expect(completedStatusText('search', 'web_search')).toBe('Search completed');
    expect(completedStatusText('analyze', 'analyze_product')).toBe('Product analysis complete');
    expect(statusEventText('execute', 'failed', 'web_search')).toBe('Search failed');
    expect(statusEventText('cancel', 'cancelled')).toBe('Stopped');
  });
});
