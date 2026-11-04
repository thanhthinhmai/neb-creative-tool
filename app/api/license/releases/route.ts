import { releasesHandler } from '@/lib/license/http';

/**
 * GET — the newest desktop release for a licensed computer: { tag, assets: [{ name, size }] }.
 * Header X-CT-Lease: the app's current lease; 403 when it, its key or its
 * computer is no longer in good standing. Files: /api/license/releases/<name>.
 */
export const GET = (req: Request) => releasesHandler(req);
