import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getOrCreateLocalAuthSecret } from './local-auth-secret';

describe('local auth signing secret', () => {
  let directory = '';

  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = '';
  });

  it('reuses the persisted key across API instances', () => {
    directory = mkdtempSync(join(tmpdir(), 'producttruth-auth-'));
    const secretPath = join(directory, '.local-data', 'local-auth-signing-secret');

    const firstSecret = getOrCreateLocalAuthSecret(secretPath);
    const restartedSecret = getOrCreateLocalAuthSecret(secretPath);

    expect(restartedSecret).toBe(firstSecret);
    expect(readFileSync(secretPath, 'utf8')).toBe(firstSecret);
  });

  it('does not silently replace a malformed persisted key', () => {
    directory = mkdtempSync(join(tmpdir(), 'producttruth-auth-'));
    const secretPath = join(directory, '.local-data', 'local-auth-signing-secret');
    mkdirSync(join(directory, '.local-data'), { recursive: true });
    writeFileSync(secretPath, 'invalid');

    expect(() => getOrCreateLocalAuthSecret(secretPath)).toThrow(
      'refusing to rotate active sessions',
    );
  });
});
