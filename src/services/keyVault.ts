import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { env } from '../config/env';

/**
 * Encrypts users' own API keys with AES-256-GCM before they reach MongoDB.
 * The user id is bound in as additional authenticated data, so a ciphertext
 * copied onto another user's document fails to decrypt instead of leaking.
 */
export interface IEncryptedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
}

const MIN_SECRET_LENGTH = 32;

export function isKeyVaultReady(): boolean {
  return env.KEY_ENCRYPTION_SECRET.length >= MIN_SECRET_LENGTH;
}

function masterKey(): Buffer {
  if (!isKeyVaultReady()) {
    throw new Error(`KEY_ENCRYPTION_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  return Buffer.from(hkdfSync('sha256', env.KEY_ENCRYPTION_SECRET, '', 'medicodocs-user-api-key-v1', 32));
}

export function encryptSecret(plain: string, userId: string): IEncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  cipher.setAAD(Buffer.from(userId));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptSecret(secret: IEncryptedSecret, userId: string): string {
  const decipher = createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(secret.iv, 'base64'), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
