import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from './api-client';

describe('resolveApiBaseUrl', () => {
  it('uses the same-origin API proxy when no URL is configured', () => {
    expect(resolveApiBaseUrl()).toBe('/api/v1');
  });

  it('avoids browser requests to loopback API addresses', () => {
    expect(resolveApiBaseUrl('http://localhost:4000/api/v1', true)).toBe('/api/v1');
    expect(resolveApiBaseUrl('http://127.0.0.1:4000/api/v1', true)).toBe('/api/v1');
    expect(resolveApiBaseUrl('http://[::1]:4000/api/v1', true)).toBe('/api/v1');
  });

  it('preserves externally reachable API URLs and server-side loopback URLs', () => {
    expect(resolveApiBaseUrl('https://api.example.com/api/v1', true)).toBe(
      'https://api.example.com/api/v1',
    );
    expect(resolveApiBaseUrl('http://localhost:4000/api/v1', false)).toBe(
      'http://localhost:4000/api/v1',
    );
  });
});
