import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { writeJson } from './jsonFile';
import { isSealed, SECRET_FILE, unseal } from './vault';

/**
 * A store's content in plain JSON: the secret stores are sealed with this
 * computer's key (lib/accounts/vault.ts), so a backup file carries them
 * opened (it is locked with its own password) and a restore seals them again
 * with the key of the computer it lands on.
 */
function plain(rel: string, buf: Buffer): Buffer {
  if (!SECRET_FILE.test(path.basename(rel))) return buf;
  try {
    const v = JSON.parse(buf.toString('utf8'));
    return isSealed(v) ? Buffer.from(JSON.stringify(unseal(v), null, 2)) : buf;
  } catch {
    return buf;
  }
}

/**
 * Backups of everything the Accounts page set up, so a lost or overwritten
 * file (the proxy list was once lost that way) can be put back:
 *   API keys, proxies and which account uses which, pacing settings, the list
 *   of browser accounts, the ChatGPT · direct sign-ins, the Claude · plan
 *   sign-ins, and the settings: General, Notifications (Telegram / webhook),
 *   the webhooks' Public URL. The database (videos, ads, users, tokens,
 *   webhook endpoints) has its own backup: lib/backup/db.ts.
 * Not included: the Chrome profiles of Flow / ChatGPT (their cookies are
 * locked to this Windows user and large) — those accounts are signed in again.
 *
 * Two kinds:
 *   - a file to download, encrypted with a password (AES-256-GCM, key from
 *     scrypt) — for another computer or safekeeping;
 *   - a daily copy on this computer (backups/accounts-YYYY-MM-DD, last 7),
 *     taken the first time a store is saved each day.
 */

const root = () => path.dirname(profileDir('flow'));
const snapshotsDir = () => path.join(root(), 'backups');
const KEEP_DAYS = 7;
const FORMAT = 'creative-tool-accounts';
/** Settings kept with the accounts: General (app-settings), Notifications (Telegram / webhook, sealed), the webhooks' Public URL, the database backup schedule. */
const SETTINGS_FILES = ['app-settings.json', 'notify-settings.json', 'webhook-settings.json', 'db-backup-settings.json', 'auto-fix-settings.json', 'meta-settings.json', 'meta-connections.json', 'scrapecreators-settings.json', 'sales-settings.json', 'schedules-settings.json'];

/** The files a backup holds, relative to the stores folder. */
function backupFiles(): string[] {
  const out: string[] = [];
  const add = (rel: string) => existsSync(path.join(root(), rel)) && out.push(rel);
  for (const f of ['api-keys.json', 'proxies.json', 'account-settings.json', 'accounts.json', 'flow-project.json', ...SETTINGS_FILES]) add(f);
  let names: string[] = [];
  try {
    names = readdirSync(root());
  } catch {
    return out;
  }
  for (const n of names) {
    if (/^codex-auth(-\d+)?\.json$/.test(n)) add(n);
    if (/^claude-code(-\d+)?$/.test(n)) {
      add(`${n}/.credentials.json`);
      add(`${n}/.claude.json`);
    }
  }
  return out;
}

export interface BackupSummary {
  apiKeys: number;
  proxies: number;
  codexSignIns: number;
  claudeSignIns: number;
  /** Settings files included (app-settings, notify-settings, webhook-settings). */
  settings: number;
  files: string[];
}

function summarise(files: Record<string, string>): BackupSummary {
  const json = (rel: string) => {
    try {
      return JSON.parse(plain(rel, Buffer.from(files[rel], 'base64')).toString('utf8'));
    } catch {
      return null;
    }
  };
  const keys = json('api-keys.json');
  const proxies = json('proxies.json');
  return {
    apiKeys: keys?.keys ? Object.values(keys.keys as Record<string, unknown[]>).reduce((n, l) => n + l.length, 0) : 0,
    proxies: proxies?.proxies?.length ?? 0,
    codexSignIns: Object.keys(files).filter((f) => /^codex-auth/.test(f)).length,
    claudeSignIns: Object.keys(files).filter((f) => /\/\.credentials\.json$/.test(f)).length,
    settings: Object.keys(files).filter((f) => SETTINGS_FILES.includes(f)).length,
    files: Object.keys(files),
  };
}

function collect(): Record<string, string> {
  return Object.fromEntries(backupFiles().map((rel) => [rel, plain(rel, readFileSync(path.join(root(), rel))).toString('base64')]));
}

function keyFrom(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

/** The encrypted backup file's text. */
export function exportBackup(password: string): { text: string; summary: BackupSummary } {
  if (password.length < 8) throw new Error('Use a password of at least 8 characters.');
  const files = collect();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(password, salt), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify({ createdAt: Date.now(), files })), cipher.final()]);
  const text = JSON.stringify({
    format: FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
  return { text, summary: summarise(files) };
}

function decrypt(text: string, password: string): { createdAt: number; files: Record<string, string> } {
  let box: { format?: string; salt: string; iv: string; tag: string; data: string };
  try {
    box = JSON.parse(text);
  } catch {
    throw new Error('This is not a backup file.');
  }
  if (box.format !== FORMAT) throw new Error('This is not a Creative Tool accounts backup.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(password, Buffer.from(box.salt, 'base64')), Buffer.from(box.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new Error('Wrong password, or the file is damaged.');
  }
}

/** What an encrypted backup holds (nothing is changed). */
export function inspectBackup(text: string, password: string): BackupSummary & { createdAt: number } {
  const b = decrypt(text, password);
  return { ...summarise(b.files), createdAt: b.createdAt };
}

/** Only known store files, inside the stores folder. */
function safeRel(rel: string): boolean {
  if (rel.includes('..') || path.isAbsolute(rel)) return false;
  return /^(api-keys|proxies|account-settings|accounts|flow-project|app-settings|notify-settings|webhook-settings|db-backup-settings|auto-fix-settings|meta-settings|meta-connections|scrapecreators-settings|sales-settings|schedules-settings)\.json$|^codex-auth(-\d+)?\.json$|^claude-code(-\d+)?\/\.(credentials|claude)\.json$/.test(
    rel,
  );
}

/** Put files back. What is there now is first copied to backups/before-restore-<time>. */
function apply(files: Record<string, string>): BackupSummary {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const before = path.join(snapshotsDir(), `before-restore-${stamp}`);
  for (const rel of backupFiles()) {
    mkdirSync(path.dirname(path.join(before, rel)), { recursive: true });
    copyFileSync(path.join(root(), rel), path.join(before, rel));
  }
  const written: Record<string, string> = {};
  for (const [rel, b64] of Object.entries(files)) {
    if (!safeRel(rel)) continue;
    const target = path.join(root(), rel);
    mkdirSync(path.dirname(target), { recursive: true });
    const buf = plain(rel, Buffer.from(b64, 'base64'));
    // Secret stores go back sealed with this computer's key.
    if (SECRET_FILE.test(path.basename(rel))) writeJson(target, JSON.parse(buf.toString('utf8')), 0o600);
    else writeFileSync(target, buf, { mode: 0o600 });
    written[rel] = buf.toString('base64');
  }
  return summarise(written);
}

export function restoreBackup(text: string, password: string): BackupSummary {
  return apply(decrypt(text, password).files);
}

// ── Daily copies on this computer ─────────────────────────────────────────

const day = (t = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;

/** Today's copy, once a day (called after a store is saved, and by the page). Never throws. */
export function snapshotDaily(): void {
  try {
    const dir = path.join(snapshotsDir(), `accounts-${day()}`);
    if (existsSync(dir)) return;
    const files = backupFiles();
    if (!files.length) return;
    for (const rel of files) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      copyFileSync(path.join(root(), rel), path.join(dir, rel));
    }
    // Keep the last KEEP_DAYS daily copies (restore safety copies are kept too, for 30 days).
    const all = readdirSync(snapshotsDir());
    const daily = all.filter((n) => /^accounts-\d{4}-\d{2}-\d{2}$/.test(n)).sort();
    for (const old of daily.slice(0, Math.max(0, daily.length - KEEP_DAYS))) rmSync(path.join(snapshotsDir(), old), { recursive: true, force: true });
    for (const n of all.filter((x) => x.startsWith('before-restore-'))) {
      const p = path.join(snapshotsDir(), n);
      if (Date.now() - statSync(p).mtimeMs > 30 * 86_400_000) rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* a copy that fails must not stop a save */
  }
}

function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const n of readdirSync(path.join(dir, rel))) {
      const r = rel ? `${rel}/${n}` : n;
      if (statSync(path.join(dir, r)).isDirectory()) walk(r);
      else out[r] = readFileSync(path.join(dir, r)).toString('base64');
    }
  };
  walk('');
  return out;
}

export interface Snapshot extends BackupSummary {
  name: string;
  at: number;
  kind: 'daily' | 'before-restore';
}

export function listSnapshots(): Snapshot[] {
  try {
    return readdirSync(snapshotsDir())
      .filter((n) => /^accounts-\d{4}-\d{2}-\d{2}$|^before-restore-/.test(n))
      .map((name) => {
        const dir = path.join(snapshotsDir(), name);
        return {
          name,
          at: statSync(dir).mtimeMs,
          kind: name.startsWith('before') ? ('before-restore' as const) : ('daily' as const),
          ...summarise(filesIn(dir)),
        };
      })
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export function restoreSnapshot(name: string): BackupSummary {
  if (!/^accounts-\d{4}-\d{2}-\d{2}$|^before-restore-[\w-]+$/.test(name)) throw new Error('No such copy.');
  const dir = path.join(snapshotsDir(), name);
  if (!existsSync(dir)) throw new Error('No such copy.');
  return apply(filesIn(dir));
}
