/**
 * A lease: what the license server hands a computer for a key, signed with
 * Ed25519. The app keeps it and works while it is valid; it asks for a new one
 * every 15 minutes, so a revoked key stops a computer within 15 minutes when it
 * is online, and when the lease runs out (LEASE_DAYS) when it is not.
 *
 *   <base64url(JSON payload)>.<base64url(signature of the first part)>
 *
 * Shared by the server (lib/license/issuer.ts signs) and the desktop app
 * (desktop/license.ts checks): node:crypto only, no app imports.
 */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { LICENSE_PUBLIC_KEY } from './publicKey';

/** How long a computer may work without reaching the server. */
export const LEASE_DAYS = 3;
/** How often the app asks for a new lease. */
export const RENEW_EVERY_MS = 15 * 60_000;

export interface LeasePayload {
  v: 1;
  /** The license's id. */
  lid: string;
  /** The computer it was given to (sha256 of its id). */
  did: string;
  /** Who the key is for. */
  label: string;
  /** Issued at / ends at, ms (the server's clock). */
  iat: number;
  exp: number;
  /** When the key itself ends, ms; null = never. */
  keyExp: number | null;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signLease(payload: LeasePayload, privateKeyB64: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64'), format: 'der', type: 'pkcs8' });
  const body = b64u(JSON.stringify(payload));
  return `${body}.${b64u(sign(null, Buffer.from(body), key))}`;
}

let publicKey: ReturnType<typeof createPublicKey> | null = null;

/** The payload when the signature holds, else null. Says nothing about the dates: see leaseProblem. */
export function readLease(lease: string | null | undefined, publicKeyB64 = LICENSE_PUBLIC_KEY): LeasePayload | null {
  if (!lease || typeof lease !== 'string') return null;
  const [body, sig, extra] = lease.split('.');
  if (!body || !sig || extra !== undefined) return null;
  try {
    const key =
      publicKeyB64 === LICENSE_PUBLIC_KEY
        ? (publicKey ??= createPublicKey({ key: Buffer.from(LICENSE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' }))
        : createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(body), key, Buffer.from(sig, 'base64url'))) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LeasePayload;
    if (p?.v !== 1 || typeof p.lid !== 'string' || typeof p.did !== 'string' || typeof p.exp !== 'number' || typeof p.iat !== 'number') return null;
    return p;
  } catch {
    return null;
  }
}

/**
 * Why a lease does not let this computer work now, or null when it does.
 * `lastServerTime`: the server's clock at the last renewal — a computer clock
 * set back before it (to stretch an old lease) is refused.
 */
export function leaseProblem(p: LeasePayload | null, deviceId: string, now = Date.now(), lastServerTime = 0): string | null {
  if (!p) return 'The license on this computer is not valid.';
  if (p.did !== deviceId) return 'This license was given to another computer.';
  // A few minutes of drift are normal; more is a clock set back.
  if (now < Math.max(p.iat, lastServerTime) - 10 * 60_000) return 'The computer’s clock is behind. Set the date and time right, then try again.';
  if (p.keyExp != null && now >= p.keyExp) return 'The license key has ended.';
  if (now >= p.exp) return `The license could not be renewed for ${LEASE_DAYS} days. Connect to the internet, then try again.`;
  return null;
}
