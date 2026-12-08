import { describe, expect, it } from 'vitest';
import { AnalyzeProductRequestSchema } from './index.js';

describe('AnalyzeProductRequestSchema', () => {
  it('validates a valid analysis request with defaults', () => {
    const result = AnalyzeProductRequestSchema.parse({
      url: 'https://www.amazon.in/dp/B09XS7JWHH',
    });
    expect(result.mode).toBe('standard');
    expect(result.reviewLimit).toBe(20);
  });

  it('rejects out-of-range review limits', () => {
    const result = AnalyzeProductRequestSchema.safeParse({
      url: 'https://www.amazon.in/dp/B09XS7JWHH',
      reviewLimit: 5,
    });
    expect(result.success).toBe(false);
  });
});
