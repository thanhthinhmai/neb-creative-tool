/**
 * The desktop app's license key (the issuing side: lib/license/issuer.ts).
 *
 *   first start   the license window asks for the key → POST <server>/api/license/lease
 *   every 15 min  the same call renews the lease (signed, 3 days)
 *   refused       (revoked, ended, computer removed) → the app locks
 *   offline       the stored lease keeps working until it runs out → then it locks
 *
 * Only when the app was built with a license server (CT_LICENSE_SERVER at
 * `npm run desktop:build`, or set when it runs); without one nothing here
 * applies and the app runs as before.
 *
 * The computer is known by sha256 of its own id (Windows MachineGuid, macOS
 * IOPlatformUUID, Linux machine-id), so copying the app's settings to another
 * computer does not copy the license. The key is kept encrypted (safeStorage /
 * Keychain, through the `secret` functions main.ts passes in); the lease is
 * signed, so it is kept as it is.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { LEASE_DAYS, leaseProblem, readLease, RENEW_EVERY_MS, type LeasePayload } from '../lib/license/lease';

declare const __LICENSE_SERVER__: string;
const BUILT_SERVER = typeof __LICENSE_SERVER__ === 'string' ? __LICENSE_SERVER__ : '';

/** Existing installs that get the version with licensing: this long to enter a key. */
export const GRACE_DAYS = 14;

export interface LicenseStore {
  lease?: string;
  /** The highest clock seen: the server's at renewal, this computer's at each check (a clock set back is caught). */
  licenseClock?: number;
  /** Why the server refused the key, until a key is accepted. */
  licenseRefused?: string;
  /** An install from before licensing: may run without a key until then. */
  licenseGraceUntil?: number;
  /** A random id, only when the computer's own id cannot be read. */
  installId?: string;
}

export interface LicenseIo {
  read: () => LicenseStore;
  write: (patch: Partial<LicenseStore>) => void;
  getKey: () => string | null;
  setKey: (key: string | null) => void;
  version: string;
  log: (line: string) => void;
  /** Not packaged (tests): CT_DEVICE_SEED may stand in for the computer's id. Never in an installed app, where it would let two computers share a seat. */
  testing: boolean;
}

export interface LicenseState {
  ok: boolean;
  /** Why it does not let the app work. */
  reason?: string;
  /** Who the key is for, from the lease. */
  label?: string;
  keyEnds?: number | null;
  leaseEnds?: number;
  hasKey: boolean;
}

let io: LicenseIo | null = null;

export function initLicense(o: LicenseIo) {
  io = o;
}

/** The license server, or '' when this build does not use licenses. */
export const licenseServer = () => (process.env.CT_LICENSE_SERVER?.trim() || BUILT_SERVER).replace(/\/+$/, '');
export const licenseRequired = () => Boolean(licenseServer());

function machineId(): string | null {
  try {
    if (io?.testing && process.env.CT_DEVICE_SEED?.trim()) return process.env.CT_DEVICE_SEED.trim(); // tests: a second "computer"
    if (process.platform === 'win32') {
      const r = spawnSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
      return /MachineGuid\s+REG_SZ\s+(\S+)/.exec(r.stdout ?? '')?.[1] ?? null;
    }
    if (process.platform === 'darwin') {
      const r = spawnSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' });
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(r.stdout ?? '')?.[1] ?? null;
    }
    return readFileSync('/etc/machine-id', 'utf8').trim() || null;
  } catch {
    return null;
  }
}

let did = '';
/** This computer, as the license server knows it. */
export function deviceId(): string {
  if (did) return did;
  let id = machineId();
  if (!id) {
    id = io!.read().installId ?? randomUUID();
    io!.write({ installId: id });
  }
  did = createHash('sha256').update(`creativetool-device:${id}`).digest('hex');
  return did;
}

/** The highest clock seen, now included. */
function clock(now = Date.now()): number {
  const seen = io!.read().licenseClock ?? 0;
  if (now > seen) io!.write({ licenseClock: now });
  return Math.max(seen, now);
}

/** What the stored lease allows now, without asking the server. */
export function licenseState(): LicenseState {
  const s = io!.read();
  const hasKey = Boolean(io!.getKey());
  if (s.licenseRefused) return { ok: false, reason: s.licenseRefused, hasKey };
  const p: LeasePayload | null = readLease(s.lease);
  const now = Date.now();
  const problem = s.lease ? leaseProblem(p, deviceId(), now, s.licenseClock ?? 0) : 'Enter your license key.';
  clock(now);
  return { ok: !problem, reason: problem ?? undefined, label: p?.label, keyEnds: p?.keyExp ?? null, leaseEnds: p?.exp, hasKey };
}

/** The current lease, for the update downloads (X-CT-Lease). */
export const currentLease = () => io?.read().lease ?? null;

type Answer = { ok: true } | { ok: false; refused: boolean; error: string };

async function ask(key: string): Promise<Answer> {
  let r: Response;
  try {
    r = await fetch(`${licenseServer()}/api/license/lease`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, deviceId: deviceId(), deviceName: os.hostname(), os: process.platform, version: io!.version }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, refused: false, error: `The license server does not answer (${e instanceof Error ? e.message : e}).` };
  }
  const j = (await r.json().catch(() => null)) as { lease?: string; serverTime?: number; error?: string; code?: string } | null;
  if (r.ok && j?.lease) {
    const p = readLease(j.lease);
    // Signed by someone else, or for another computer: never kept.
    if (!p || p.did !== deviceId()) return { ok: false, refused: false, error: 'The license server sent a lease this app does not accept.' };
    io!.write({ lease: j.lease, licenseRefused: undefined, licenseClock: Math.max(io!.read().licenseClock ?? 0, j.serverTime ?? 0) });
    return { ok: true };
  }
  // 403: the server's verdict on the key. Anything else (429, 5xx, a proxy page): try again later.
  if (r.status === 403 && j?.code) return { ok: false, refused: true, error: j.error ?? 'The license key was refused.' };
  return { ok: false, refused: false, error: j?.error ?? `The license server answered ${r.status}.` };
}

/** The key typed in the license window: kept only when the server accepts it. */
export async function activate(raw: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = raw.trim();
  if (!key) return { ok: false, error: 'Type the license key.' };
  const r = await ask(key);
  if (!r.ok) return { ok: false, error: r.error };
  io!.setKey(key);
  io!.write({ licenseGraceUntil: undefined });
  io!.log('license: key accepted');
  return { ok: true };
}

/**
 * Renews with the stored key. "refused" also forgets the lease, so the app
 * locks now and stays locked, offline too, until a key is accepted.
 */
export async function renew(): Promise<'ok' | 'refused' | 'offline' | 'no-key'> {
  const key = io!.getKey();
  if (!key) return 'no-key';
  const r = await ask(key);
  if (r.ok) return 'ok';
  if (r.refused) {
    io!.write({ lease: undefined, licenseRefused: r.error });
    io!.log(`license: refused: ${r.error}`);
    return 'refused';
  }
  io!.log(`license: renewal failed: ${r.error}`);
  return 'offline';
}

/**
 * An install from before licensing (it has a setup already, no key): the
 * days left to enter one, else null. Starts counting on its first start.
 */
export function graceDaysLeft(existingInstall: boolean): number | null {
  if (io!.getKey()) return null;
  let until = io!.read().licenseGraceUntil;
  if (!until) {
    if (!existingInstall) return null;
    until = Date.now() + GRACE_DAYS * 24 * 60 * 60_000;
    io!.write({ licenseGraceUntil: until });
  }
  const left = Math.ceil((until - Date.now()) / (24 * 60 * 60_000));
  return left > 0 ? left : null;
}

let timer: NodeJS.Timeout | null = null;

/**
 * Renews every 15 minutes. `onChecked` after each try (the lease may have
 * changed); `onLocked` when the license stops letting the app work.
 */
export function keepRenewing(o: { onChecked: () => void; onLocked: (reason: string) => void; inGrace: () => boolean }) {
  if (timer) return;
  timer = setInterval(async () => {
    if (!io!.getKey()) {
      if (!o.inGrace()) o.onLocked('Enter your license key: the days to do it are over.');
      return;
    }
    await renew();
    o.onChecked();
    const s = licenseState();
    if (!s.ok) o.onLocked(s.reason ?? 'The license stopped.');
  }, Number(process.env.CT_LICENSE_RENEW_MS) || RENEW_EVERY_MS);
}

export const LEASE_DAYS_OFFLINE = LEASE_DAYS;
