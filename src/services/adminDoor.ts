import { hkdfSync, timingSafeEqual } from 'crypto';
import { env } from '../config/env';
import { isKeyVaultReady } from './keyVault';

/**
 * The admin page has no fixed address: it is worked out from the server's secret, so it can't be guessed.
 * This only keeps the page out of sight. What protects the data is the admin check on every request.
 */
export function adminPath(): string | null {
  if (!isKeyVaultReady()) return null;
  return Buffer.from(hkdfSync('sha256', env.KEY_ENCRYPTION_SECRET, '', 'medicodocs-admin-path-v1', 12)).toString('hex');
}

export function isAdminPath(value: string): boolean {
  const path = adminPath();
  return !!path && value.length === path.length && timingSafeEqual(Buffer.from(value.padEnd(path.length)).subarray(0, path.length), Buffer.from(path));
}
