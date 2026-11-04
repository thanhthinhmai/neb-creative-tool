/**
 * Which paths need what — shared by proxy.ts and the pages that check again.
 * No server imports: pure rules.
 */

export const SESSION_COOKIE = 'ct_session';

/** Reachable without signing in. */
export function isPublic(path: string): boolean {
  if (path === '/login' || path === '/login/forbidden') return true;
  // Sign-in itself (the rest of /api/auth — users, own password — needs a session).
  if (/^\/api\/auth\/(state|setup|login|logout)$/.test(path)) return true;
  // Uptime monitors and the deploy script: up or not, nothing more.
  if (path === '/api/health') return true;
  // The desktop app renewing its license key and fetching new versions: the key / lease is the credential.
  if (path.startsWith('/api/license/')) return true;
  // Review links sent to people outside: the page, its verdict API, and the images it shows.
  if (path.startsWith('/share/') || path.startsWith('/api/share/')) return true;
  // Files from /public: the exports a share page shows live in /generated under random
  // 24-character names (nothing lists them); the rest are icons, styles and voice samples.
  if (/^\/(generated|static-ads|styles|voice-picks)\/[^/]+\.[a-z0-9]+$/i.test(path)) return true;
  if (/^\/[^/]+\.(svg|png|ico|txt|webmanifest)$/i.test(path)) return true;
  return false;
}

/** The owner only: accounts, proxies, keys, settings, users. */
export function isOwnerOnly(path: string): boolean {
  if (path === '/accounts' || path.startsWith('/accounts/') || path === '/settings' || path.startsWith('/settings/')) return true;
  return /^\/api\/(accounts|proxies|keys|notify|settings|codex|claude-plan|auth\/users|licenses)(\/|$)/.test(path);
}

export function isApi(path: string): boolean {
  return path.startsWith('/api/');
}
