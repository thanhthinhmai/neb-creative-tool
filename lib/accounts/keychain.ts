import { execFileSync } from 'node:child_process';

/**
 * The macOS login Keychain, through Apple's own `security` tool.
 *
 * Not Electron's safeStorage: its Keychain item trusts the app by its
 * signature, and an ad-hoc signed app has a new signature with every version,
 * so macOS would ask for the Keychain password after each update. Items made by
 * `security` trust `security`, which never changes: no questions, and the
 * server, the worker and scripts all read them the same way.
 */

const SECURITY = '/usr/bin/security';
const NOT_FOUND = 44; // errSecItemNotFound

/** The secret kept under service + account, or null when there is none. */
export function keychainGet(service: string, account: string): string | null {
  try {
    return execFileSync(SECURITY, ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    }).trim();
  } catch (e) {
    if ((e as { status?: number }).status === NOT_FOUND) return null;
    throw new Error(`The macOS Keychain did not answer (${service}): ${(e as Error).message.split('\n')[0]}`);
  }
}

/**
 * Keeps (or replaces) a secret. It goes in through `security -i` on stdin, so
 * it never shows in the process list, and is read back to be sure it is there.
 */
export function keychainSet(service: string, account: string, secret: string): void {
  // `security -i` splits its line on spaces and quotes.
  if (/["\\]/.test(service) || /["\\\s]/.test(account + secret)) throw new Error('Keychain values cannot hold quotes, backslashes or (except the service) spaces.');
  execFileSync(SECURITY, ['-i'], {
    input: `add-generic-password -U -s "${service}" -a "${account}" -w "${secret}"\n`,
    stdio: ['pipe', 'ignore', 'pipe'],
    timeout: 30_000,
  });
  if (keychainGet(service, account) !== secret) throw new Error(`The macOS Keychain did not keep the secret (${service}).`);
}

export function keychainDelete(service: string, account: string): void {
  try {
    execFileSync(SECURITY, ['delete-generic-password', '-s', service, '-a', account], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    /* not there */
  }
}
