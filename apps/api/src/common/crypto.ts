import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface EncryptedSecret {
  encryptedCredential: string;
  keyIv: string;
  keyTag: string;
  maskedHint: string;
}

function normalizeAes256Key(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const base64Buf = Buffer.from(trimmed, 'base64');
  if (base64Buf.length === 32) {
    return base64Buf;
  }
  throw new Error(
    'CREDENTIALS_ENCRYPTION_KEY must be a 64-char hex string or base64-encoded 32-byte key.',
  );
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function encryptSecret(plaintext: string, encryptionKeyRaw: string): EncryptedSecret {
  const key = normalizeAes256Key(encryptionKeyRaw);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    encryptedCredential: encrypted.toString('base64'),
    keyIv: iv.toString('base64'),
    keyTag: tag.toString('base64'),
    maskedHint: maskSecret(plaintext),
  };
}

export function decryptSecret(
  payload: { encryptedCredential: string; keyIv: string; keyTag: string },
  encryptionKeyRaw: string,
): string {
  const key = normalizeAes256Key(encryptionKeyRaw);
  const iv = Buffer.from(payload.keyIv, 'base64');
  const tag = Buffer.from(payload.keyTag, 'base64');
  const encrypted = Buffer.from(payload.encryptedCredential, 'base64');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
