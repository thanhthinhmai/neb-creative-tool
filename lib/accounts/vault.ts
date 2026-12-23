import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { keychainDelete, keychainGet, keychainSet } from './keychain';

/**
 * Secrets at rest: the stores that hold keys, tokens and passwords (API keys,
 * proxies, the notice bot token, the ChatGPT · direct sign-ins) are written
 * encrypted (AES-256-GCM) with one master key.
 *
 * The master key itself:
 *   - Windows: kept in vault.key protected with DPAPI for the current Windows
 *     user — only this user on this computer can open it (the app and the
 *     worker run as that user; a copy of the folder elsewhere is unreadable);
 *   - macOS: in the login Keychain (lib/accounts/keychain.ts); vault.key only
 *     names the Keychain item. A key kept in the file by an older version is
 *     moved into the Keychain the first time it is read;
 *   - elsewhere (a Linux VPS): VAULT_KEY (base64, 32 bytes) from the
 *     environment, else vault.key readable by its owner only.
 * Read once per process. The Claude · plan sign-in is kept by Claude Code
 * itself and Chrome encrypts its own cookies, so neither goes through here.
 */

const root = () => path.dirname(profileDir('flow'));
const keyFile = () => path.join(root(), 'vault.key');

let master: Buffer | null = null;

function powershell(script: string, input: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, VAULT_IN: input },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  }).trim();
}

const KEYCHAIN_SERVICE = 'CreativeTool vault';

/** A fresh Keychain item for the key: each process its own name, so two starting at once never overwrite each other's. */
function toKeychain(key: Buffer): string {
  const account = `vault-${randomBytes(6).toString('hex')}`;
  keychainSet(KEYCHAIN_SERVICE, account, key.toString('base64'));
  return `keychain:${account}`;
}

const DPAPI = (fn: 'Protect' | 'Unprotect') =>
  `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:VAULT_IN); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${fn}($b,$null,'CurrentUser'))`;

function masterKey(): Buffer {
  if (master) return master;
  if (process.env.VAULT_KEY) {
    const k = Buffer.from(process.env.VAULT_KEY, 'base64');
    if (k.length !== 32) throw new Error('VAULT_KEY must be 32 bytes, base64.');
    return (master = k);
  }
  const file = keyFile();
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8').trim();
    const [kind, value] = text.includes(':') ? (text.split(':', 2) as [string, string]) : ['raw', text];
    let key: Buffer;
    if (kind === 'dpapi') key = Buffer.from(powershell(DPAPI('Unprotect'), value), 'base64');
    else if (kind === 'keychain') {
      const kept = keychainGet(KEYCHAIN_SERVICE, value);
      if (!kept) throw new Error(`The vault key is missing from the macOS Keychain (item "${KEYCHAIN_SERVICE}", account ${value}). Saved keys and passwords cannot be opened.`);
      key = Buffer.from(kept, 'base64');
    } else key = Buffer.from(value, 'base64');
    if (key.length !== 32) throw new Error('vault.key does not hold a 32-byte key.');
    if (kind === 'raw' && process.platform === 'darwin') moveToKeychain(file, key);
    return (master = key);
  }
  const fresh = randomBytes(32);
  mkdirSync(root(), { recursive: true });
  const stored =
    process.platform === 'win32'
      ? `dpapi:${powershell(DPAPI('Protect'), fresh.toString('base64'))}`
      : process.platform === 'darwin'
        ? keychainOrFile(fresh)
        : `raw:${fresh.toString('base64')}`;
  // wx: another process may be creating it at the same moment — then read theirs.
  try {
    writeFileSync(file, stored, { mode: 0o600, flag: 'wx' });
  } catch {
    // Lost the race: use the key the other process kept, and drop ours.
    if (stored.startsWith('keychain:')) keychainDelete(KEYCHAIN_SERVICE, stored.slice('keychain:'.length));
    return masterKey();
  }
  return (master = fresh);
}

/** The Keychain when it answers (it may not, over SSH with the Keychain locked); else the file, owner-only, as on Linux. */
function keychainOrFile(key: Buffer): string {
  try {
    return toKeychain(key);
  } catch (e) {
    console.warn(`vault: the key is kept in vault.key, not the Keychain (${e instanceof Error ? e.message : e})`);
    return `raw:${key.toString('base64')}`;
  }
}

/** An older vault.key with the key in plain text: the key goes into the Keychain, the file keeps only its name. */
function moveToKeychain(file: string, key: Buffer) {
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, toKeychain(key), { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    console.warn(`vault: the key stays in vault.key (${e instanceof Error ? e.message : e})`);
  }
}

export interface Sealed {
  $vault: 1;
  iv: string;
  tag: string;
  data: string;
}

export function isSealed(v: unknown): v is Sealed {
  return Boolean(v && typeof v === 'object' && (v as Sealed).$vault === 1 && typeof (v as Sealed).data === 'string');
}

export function seal(value: unknown): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', masterKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return { $vault: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function unseal<T>(s: Sealed): T {
  const d = createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(s.iv, 'base64'));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8')) as T;
}

/** The stores written sealed, by file name. */
export const SECRET_FILE = /^(api-keys|proxies|notify-settings|meta-settings|meta-connections|scrapecreators-settings|sales-settings)\.json$|^codex-auth(-\d+)?\.json$/;
