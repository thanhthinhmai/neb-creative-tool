import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';

/**
 * Secrets at rest: the stores that hold keys, tokens and passwords (API keys,
 * proxies, the notice bot token, the ChatGPT · direct sign-ins) are written
 * encrypted (AES-256-GCM) with one master key.
 *
 * The master key itself:
 *   - Windows: kept in vault.key protected with DPAPI for the current Windows
 *     user — only this user on this computer can open it (the app and the
 *     worker run as that user; a copy of the folder elsewhere is unreadable);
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
    master = kind === 'dpapi' ? Buffer.from(powershell(DPAPI('Unprotect'), value), 'base64') : Buffer.from(value, 'base64');
    if (master.length !== 32) throw new Error('vault.key does not hold a 32-byte key.');
    return master;
  }
  const fresh = randomBytes(32);
  mkdirSync(root(), { recursive: true });
  const stored = process.platform === 'win32' ? `dpapi:${powershell(DPAPI('Protect'), fresh.toString('base64'))}` : `raw:${fresh.toString('base64')}`;
  // wx: another process may be creating it at the same moment — then read theirs.
  try {
    writeFileSync(file, stored, { mode: 0o600, flag: 'wx' });
  } catch {
    return masterKey();
  }
  return (master = fresh);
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
export const SECRET_FILE = /^(api-keys|proxies|notify-settings)\.json$|^codex-auth(-\d+)?\.json$/;
