import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '@producttruth/config';
import { parseCookies, shouldUseSecureCookies, timingSafeEqualStrings } from './auth-cookies';

describe('auth cookie helpers', () => {
  it('requests Secure cookies in production and for forwarded HTTPS', () => {
    const productionConfig = loadConfig({ NODE_ENV: 'production', APP_ENV: 'production' });
    const testConfig = loadConfig({ NODE_ENV: 'test', APP_ENV: 'local' });
    expect(
      shouldUseSecureCookies({ secure: false, headers: {} } as Request, productionConfig),
    ).toBe(true);
    expect(
      shouldUseSecureCookies(
        { secure: false, headers: { 'x-forwarded-proto': 'https' } } as unknown as Request,
        testConfig,
      ),
    ).toBe(true);
    expect(shouldUseSecureCookies({ secure: false, headers: {} } as Request, testConfig)).toBe(
      false,
    );
  });

  it('parses encoded cookie values and compares tokens safely', () => {
    expect(parseCookies('pt_session=a%2Eb; pt_csrf=tok_en')).toEqual({
      pt_session: 'a.b',
      pt_csrf: 'tok_en',
    });
    expect(timingSafeEqualStrings('abcdef', 'abcdef')).toBe(true);
    expect(timingSafeEqualStrings('abcdef', 'abcdeg')).toBe(false);
    expect(timingSafeEqualStrings('short', 'longer-value')).toBe(false);
  });
});
