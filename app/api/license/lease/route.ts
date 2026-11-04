import { leaseHandler } from '@/lib/license/http';

/**
 * POST { key, deviceId, deviceName?, os?, version? } — the desktop app
 * activating or renewing its license key (lib/license/issuer.ts). No sign-in:
 * the key is the credential. Answers { lease, label, expiresAt, serverTime },
 * or 403 { error, code } (unknown, revoked, expired, device_limit,
 * device_removed). 404 where this install does not issue keys.
 */
export const POST = (req: Request) => leaseHandler(req);
