/**
 * Which paths need what — shared by proxy.ts and the pages that check again.
 * No server imports: pure rules.
 */

export const SESSION_COOKIE = 'ct_session';
/** Set by the desktop app in its own window on the server computer, which is always signed in (desktop/main.ts): no "Sign out" there. Shows things only, grants nothing. */
export const DESKTOP_COOKIE = 'ct_desktop';

/** Reachable without signing in. */
export function isPublic(path: string): boolean {
  if (path === '/login' || path === '/login/forbidden') return true;
  // Sign-in itself (the rest of /api/auth — users, own password — needs a session).
  if (/^\/api\/auth\/(state|setup|login|logout)$/.test(path)) return true;
  // The desktop app's window on the server computer: its secret, or a one-time link, is the credential (lib/auth/desktop.ts).
  if (path === '/api/auth/desktop') return true;
  // Uptime monitors and the deploy script: up or not, nothing more.
  if (path === '/api/health') return true;
  // The desktop app renewing its license key and fetching new versions: the key / lease is the credential.
  if (path.startsWith('/api/license/')) return true;
  // Facebook's answer in the sign-in window, which has no app session: its one-time state is the credential (lib/channels/meta/connect.ts).
  if (path === '/api/channels/meta/callback') return true;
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

/**
 * Where to go after signing in: only a path on this site, never /login. Browsers read a
 * backslash as a slash, so "/\evil.com" is "//evil.com" (another site): refused too.
 */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !/^\/[/\\]/.test(next) && !/[\u0000-\u001f]/.test(next) && !next.startsWith('/login') ? next : '/';
}

export function isApi(path: string): boolean {
  return path.startsWith('/api/');
}
