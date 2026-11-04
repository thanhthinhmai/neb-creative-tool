/**
 * The license server: keys for the desktop app, made and revoked in
 * Settings › Licenses, and the leases computers renew with them
 * (POST /api/license/lease). Runs only where LICENSE_SIGNING_KEY is set — the
 * VPS that hands out the keys; everywhere else these routes answer 404.
 *
 * A key is "CT-XXXX-XXXX-XXXX-XXXX" (80 random bits); only its sha256 is kept.
 * A computer is known by a hash of its own id. A key serves at most
 * `maxDevices` computers at once; "Remove computer" frees a seat and refuses
 * that computer from then on (adding it back = remove the old row, see removeDevice).
 */
import { createHash, randomInt } from 'node:crypto';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { licenseDevices, licenses } from '@/lib/db/schema';
import { LEASE_DAYS, readLease, signLease, type LeasePayload } from './lease';

export const issuerEnabled = () => Boolean(process.env.LICENSE_SIGNING_KEY?.trim());

// No 0/O, 1/I/L: keys are read aloud and typed.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeKey(): string {
  const groups = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''));
  return `CT-${groups.join('-')}`;
}

/** "ct 7f3k-..." as typed → "CT-7F3K-…", or null when it cannot be a key. */
export function normalizeKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = s.startsWith('CT') ? s.slice(2) : s;
  if (body.length !== 16) return null;
  return `CT-${body.match(/.{4}/g)!.join('-')}`;
}

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export type LicenseStatus = 'active' | 'revoked' | 'expired';

export function statusOf(l: { revokedAt: Date | null; expiresAt: Date | null }, now = Date.now()): LicenseStatus {
  if (l.revokedAt) return 'revoked';
  if (l.expiresAt && l.expiresAt.getTime() <= now) return 'expired';
  return 'active';
}

export async function createLicense(input: { label: string; note?: string | null; maxDevices: number; expiresAt: Date | null; createdBy: string | null }) {
  const key = makeKey();
  const [row] = await db
    .insert(licenses)
    .values({
      keyHash: hashKey(key),
      keyLast4: key.slice(-4),
      label: input.label,
      note: input.note || null,
      maxDevices: input.maxDevices,
      expiresAt: input.expiresAt,
      createdBy: input.createdBy,
    })
    .returning();
  return { key, id: row.id };
}

/** Every key with its computers, newest first. Never the key itself. */
export async function listLicenses() {
  const rows = await db.select().from(licenses).orderBy(desc(licenses.createdAt));
  const devices = await db.select().from(licenseDevices).orderBy(asc(licenseDevices.firstSeenAt));
  const now = Date.now();
  return rows.map((l) => {
    const own = devices.filter((d) => d.licenseId === l.id);
    return {
      id: l.id,
      label: l.label,
      note: l.note,
      keyLast4: l.keyLast4,
      maxDevices: l.maxDevices,
      expiresAt: l.expiresAt,
      revokedAt: l.revokedAt,
      createdAt: l.createdAt,
      status: statusOf(l, now),
      lastSeenAt: own.reduce<Date | null>((m, d) => (!m || d.lastSeenAt > m ? d.lastSeenAt : m), null),
      devices: own.map((d) => ({
        id: d.id,
        name: d.deviceName,
        os: d.os,
        appVersion: d.appVersion,
        lastIp: d.lastIp,
        firstSeenAt: d.firstSeenAt,
        lastSeenAt: d.lastSeenAt,
        removedAt: d.removedAt,
      })),
    };
  });
}

export type LicenseView = Awaited<ReturnType<typeof listLicenses>>[number];

export async function getLicense(id: string) {
  const [l] = await db.select().from(licenses).where(eq(licenses.id, id));
  return l ?? null;
}

export async function updateLicense(
  id: string,
  change: { label?: string; note?: string | null; maxDevices?: number; expiresAt?: Date | null; revoked?: boolean },
) {
  const set: Partial<typeof licenses.$inferInsert> = {};
  if (change.label !== undefined) set.label = change.label;
  if (change.note !== undefined) set.note = change.note || null;
  if (change.maxDevices !== undefined) set.maxDevices = change.maxDevices;
  if (change.expiresAt !== undefined) set.expiresAt = change.expiresAt;
  if (change.revoked !== undefined) set.revokedAt = change.revoked ? new Date() : null;
  if (!Object.keys(set).length) return;
  await db.update(licenses).set(set).where(eq(licenses.id, id));
}

export async function deleteLicense(id: string) {
  await db.delete(licenses).where(eq(licenses.id, id));
}

/**
 * "Remove computer": frees its seat and refuses it from then on. A removed
 * computer removed again is deleted, so it may activate the key afresh.
 */
export async function removeDevice(licenseId: string, rowId: string): Promise<boolean> {
  const [d] = await db
    .select()
    .from(licenseDevices)
    .where(and(eq(licenseDevices.id, rowId), eq(licenseDevices.licenseId, licenseId)));
  if (!d) return false;
  if (d.removedAt) await db.delete(licenseDevices).where(eq(licenseDevices.id, rowId));
  else await db.update(licenseDevices).set({ removedAt: new Date() }).where(eq(licenseDevices.id, rowId));
  return true;
}

export type LeaseRefusal = 'unknown' | 'revoked' | 'expired' | 'device_limit' | 'device_removed';

export type LeaseAnswer =
  | { ok: true; lease: string; label: string; expiresAt: string | null; serverTime: number }
  | { ok: false; code: LeaseRefusal; error: string };

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) || null : null);

/** Activate or renew: the same call. A new computer takes a free seat. */
export async function issueLease(input: { key: unknown; deviceId: unknown; deviceName?: unknown; os?: unknown; version?: unknown; ip?: string | null }): Promise<LeaseAnswer> {
  const key = normalizeKey(input.key);
  const deviceId = typeof input.deviceId === 'string' && /^[a-f0-9]{64}$/.test(input.deviceId) ? input.deviceId : null;
  if (!key || !deviceId) return { ok: false, code: 'unknown', error: 'That is not a license key.' };
  const [l] = await db.select().from(licenses).where(eq(licenses.keyHash, hashKey(key)));
  if (!l) return { ok: false, code: 'unknown', error: 'That license key does not exist.' };
  const status = statusOf(l);
  if (status === 'revoked') return { ok: false, code: 'revoked', error: 'This license key was revoked.' };
  if (status === 'expired') return { ok: false, code: 'expired', error: 'This license key has ended.' };

  const seen = { deviceName: clip(input.deviceName, 80), os: clip(input.os, 40), appVersion: clip(input.version, 20), lastIp: input.ip ?? null, lastSeenAt: new Date() };
  const [known] = await db
    .select()
    .from(licenseDevices)
    .where(and(eq(licenseDevices.licenseId, l.id), eq(licenseDevices.deviceId, deviceId)));
  if (known?.removedAt) return { ok: false, code: 'device_removed', error: 'This computer was removed from the license key.' };
  if (known) await db.update(licenseDevices).set(seen).where(eq(licenseDevices.id, known.id));
  else {
    const active = await db
      .select({ id: licenseDevices.id })
      .from(licenseDevices)
      .where(and(eq(licenseDevices.licenseId, l.id), isNull(licenseDevices.removedAt)));
    if (active.length >= l.maxDevices) {
      return {
        ok: false,
        code: 'device_limit',
        error: `This license key is already used on ${active.length} computer${active.length === 1 ? '' : 's'} (its limit). Remove one from the key first.`,
      };
    }
    await db.insert(licenseDevices).values({ licenseId: l.id, deviceId, ...seen }).onConflictDoNothing();
  }

  const now = Date.now();
  const keyExp = l.expiresAt ? l.expiresAt.getTime() : null;
  const payload: LeasePayload = {
    v: 1,
    lid: l.id,
    did: deviceId,
    label: l.label,
    iat: now,
    exp: Math.min(now + LEASE_DAYS * 24 * 60 * 60_000, keyExp ?? Infinity),
    keyExp,
  };
  return { ok: true, lease: signLease(payload, process.env.LICENSE_SIGNING_KEY!.trim()), label: l.label, expiresAt: l.expiresAt?.toISOString() ?? null, serverTime: now };
}

/**
 * For the update downloads: a lease that is signed, not run out, and whose key
 * and computer are still in good standing now (not only when it was signed).
 */
export async function leaseInGoodStanding(lease: string | null): Promise<boolean> {
  const p = readLease(lease);
  if (!p || p.exp <= Date.now()) return false;
  const l = await getLicense(p.lid);
  if (!l || statusOf(l) !== 'active') return false;
  const [d] = await db
    .select({ removedAt: licenseDevices.removedAt })
    .from(licenseDevices)
    .where(and(eq(licenseDevices.licenseId, l.id), eq(licenseDevices.deviceId, p.did)));
  return Boolean(d && !d.removedAt);
}
