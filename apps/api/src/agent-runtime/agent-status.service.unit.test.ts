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
  it('maps real tools to safe user-facing phases and display names', () => {
    expect(getToolStatus('web_search')).toMatchObject({
      phase: 'search',
      label: 'Searching the web...',
      displayName: 'Web Search',
    });
    expect(getToolStatus('analyze_product').label).toBe('Analyzing product information...');
    expect(getToolStatus('review_extractor').label).toBe('Extracting customer reviews...');
    expect(getToolStatus('comparison_engine').label).toBe('Comparing available products...');
    expect(getToolStatus('document_generator').label).toBe('Creating your research report...');
    expect(getToolStatus('some_unknown_tool')).toMatchObject({
      phase: 'execute',
      label: 'Running some unknown tool...',
      displayName: 'Some Unknown Tool',
    });
  });

  it('never fabricates narration for passive workflow states', () => {
    expect(statusForStep('CONTEXT_LOADING')).toBeNull();
    expect(statusForStep('INTENT_DETECTION')).toBeNull();
    expect(statusForStep('PLANNING')).toBeNull();
    expect(statusForStep('TOOL_SELECTION')).toBeNull();
    expect(statusForStep('RESULT_INSPECTION')).toBeNull();
    expect(statusForStep('EVIDENCE_VALIDATION')).toBeNull();
    expect(statusForStep('RESPONSE_GENERATION')).toBeNull();
    expect(statusForStep('PLANNING', 'Planning the best approach...')).toBeNull();
    expect(statusForStep('TOOL_EXECUTION', 'Searching 12 nonempty lines')).toEqual({
      phase: 'file',
      text: 'Analyzing your uploaded file...',
    });
    expect(statusForStep('TOOL_EXECUTION', 'Retrieving synthetic records · amazon')).toEqual({
      phase: 'retrieve',
      text: 'Extracting customer reviews...',
    });
  });

  it('sanitizes dynamic text, strips credentials/URLs, and enforces the 50-char cap', () => {
    const sanitized = sanitizeStatusText(
      'Searching https://example.com/secret with hf_abc123 and Bearer abc.def and 123e4567-e89b-12d3-a456-426614174000\nnow',
    );
    expect(sanitized).not.toContain('https://');
    expect(sanitized).not.toContain('hf_abc123');
    expect(sanitized).not.toContain('Bearer');
    expect(sanitized).not.toContain('123e4567');
    expect(sanitized).not.toContain('\n');
    expect(sanitizeStatusText('x'.repeat(200)).length).toBeLessThanOrEqual(MAX_STATUS_TEXT_LENGTH);
    expect(sanitizeStatusText('   ')).toBe('Operation update');
  });

  it('provides consistent completion and failure copy', () => {
    expect(completedStatusText('search', 'web_search')).toBe('Web search complete');
    expect(completedStatusText('analyze', 'analyze_product')).toBe('Product analysis complete');
    expect(statusEventText('execute', 'failed', 'web_search')).toBe('Web search failed');
    expect(statusEventText('cancel', 'cancelled')).toBe('Stopped');
  });
});
