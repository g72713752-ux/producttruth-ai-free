import { describe, expect, it } from 'vitest';
import { hasLiveAIConfig, hasLiveApifyConfig, hasLiveSupabaseConfig, loadConfig } from './index.js';

describe('loadConfig', () => {
  it('loads safe local defaults without external secrets', () => {
    const config = loadConfig({});
    expect(config.PERSISTENCE_MODE).toBe('local-memory');
    expect(config.QUEUE_MODE).toBe('in-memory');
    expect(config.SCRAPING_PROVIDER).toBe('fixture');
    expect(config.AI_PROVIDER).toBe('mock');
    expect(hasLiveSupabaseConfig(config)).toBe(false);
    expect(hasLiveApifyConfig(config)).toBe(false);
    expect(hasLiveAIConfig(config)).toBe(false);
  });

  it('rejects invalid port numbers', () => {
    expect(() => loadConfig({ API_PORT: '-5' })).toThrow(/API_PORT/);
  });
});
