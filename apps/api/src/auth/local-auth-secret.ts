import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function readLocalAuthSecret(filePath: string): string {
  const secret = readFileSync(filePath, 'utf8').trim();
  if (secret.length < 32) {
    throw new Error(
      'The persisted local auth signing secret is invalid; refusing to rotate active sessions.',
    );
  }
  return secret;
}

export function getOrCreateLocalAuthSecret(filePath: string): string {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });

  try {
    return readLocalAuthSecret(filePath);
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') throw error;
  }

  const secret = randomBytes(32).toString('base64url');
  try {
    writeFileSync(filePath, secret, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return secret;
  } catch (error) {
    if (getErrorCode(error) !== 'EEXIST') throw error;
    return readLocalAuthSecret(filePath);
  }
}
