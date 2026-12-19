import log from 'electron-log';

const ENCRYPTED_PREFIX = 'enc:v1:';

interface SafeStorageLike {
  isEncryptionAvailable?: () => boolean;
  encryptString?: (value: string) => Buffer;
  decryptString?: (value: Buffer) => string;
}

function getElectronSafeStorage(): SafeStorageLike | null {
  try {
    const electronModule = require('electron') as { safeStorage?: SafeStorageLike } | undefined;
    const storage = electronModule?.safeStorage;
    if (
      storage &&
      typeof storage.isEncryptionAvailable === 'function' &&
      storage.isEncryptionAvailable() &&
      typeof storage.encryptString === 'function' &&
      typeof storage.decryptString === 'function'
    ) {
      return storage;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Encrypts a sensitive setting value with Electron safeStorage (`enc:v1:` prefix)
 * when available, logging a warning if forced to store plaintext.
 */
export function encryptSecret(plain: string, label: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return '';
  const storage = getElectronSafeStorage();
  if (!storage?.encryptString) {
    log.warn(
      `[${label}] safeStorage is unavailable; storing secret without OS keystore encryption.`,
    );
    return trimmed;
  }
  const encrypted = storage.encryptString(trimmed);
  return `${ENCRYPTED_PREFIX}${encrypted.toString('base64')}`;
}

/** Decrypts an `enc:v1:` secret while preserving compatibility with legacy plaintext entries. */
export function decryptSecret(stored: string): { value: string; unreadable: boolean } {
  const trimmed = (stored || '').trim();
  if (!trimmed) return { value: '', unreadable: false };
  if (!trimmed.startsWith(ENCRYPTED_PREFIX)) {
    return { value: trimmed, unreadable: false };
  }
  const storage = getElectronSafeStorage();
  if (!storage?.decryptString) {
    return { value: '', unreadable: true };
  }
  try {
    const payload = Buffer.from(trimmed.slice(ENCRYPTED_PREFIX.length), 'base64');
    const decrypted = storage.decryptString(payload).trim();
    return decrypted ? { value: decrypted, unreadable: false } : { value: '', unreadable: true };
  } catch {
    return { value: '', unreadable: true };
  }
}
