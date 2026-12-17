import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from '../../accounts/jsonFile';
import { profileDir } from '../../browser/chrome';
import { GRAPH, readMeta } from './settings';
import { scConfigured } from '../scrapecreators';

/**
 * Connecting our Instagram and Facebook channels through the Meta app
 * (Settings › Meta app): a person who manages the channels signs in with
 * Facebook once and allows the app to read their Pages and the Instagram
 * business accounts linked to them. One Facebook sign-in covers both.
 *
 * Meta sends the browser back only to an https address registered in the app,
 * and this app runs on http://<computer>:3210. So the registered address is a
 * static page on the license VPS (deploy/license/meta-callback.html) that only
 * forwards the browser, with the code, to `<origin>/api/channels/meta/callback`
 * of the computer that started. The VPS keeps nothing; the code is worth nothing
 * without the App Secret, which stays here.
 *
 * Kept sealed in meta-connections.json: per Facebook account its Pages with
 * their Page tokens (a Page token made from a long-lived user token does not
 * expire) and their linked Instagram accounts.
 */

export const REDIRECT_URL = () => process.env.META_REDIRECT_URL?.trim() || 'https://creative.dailyneb.co/meta/callback';
export const CALLBACK_PATH = '/api/channels/meta/callback';
const TIMEOUT_MS = 15_000;
/** What we ask for: read the Pages and their insights, the linked Instagram accounts and theirs. */
export const SCOPES = ['pages_show_list', 'pages_read_engagement', 'read_insights', 'instagram_basic', 'instagram_manage_insights', 'business_management'];

export interface MetaPage {
  id: string;
  name: string;
  username: string | null;
  token: string;
  followers: number | null;
  ig: { id: string; username: string; followers: number | null } | null;
}

export interface MetaConnection {
  fbUserId: string;
  fbUserName: string;
  connectedAt: number;
  /** The long-lived user token's end (about 60 days); the Page tokens do not end with it. */
  userTokenExpires: number | null;
  pages: MetaPage[];
  /** Set when Meta refused a token: the person connects again. */
  broken: string | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'meta-connections.json');

export function readConnections(): MetaConnection[] {
  const s = readJson<{ connections?: MetaConnection[] }>(file(), () => ({}));
  return Array.isArray(s.connections) ? s.connections : [];
}

function writeConnections(list: MetaConnection[]) {
  writeJson(file(), { connections: list }, 0o600);
}

export function removeConnection(fbUserId: string) {
  writeConnections(readConnections().filter((c) => c.fbUserId !== fbUserId));
}

/** Mark the connection that holds this Page or Instagram account as needing a new sign-in. */
export function markBroken(id: string, why: string) {
  const list = readConnections();
  let hit = false;
  for (const c of list) if (c.pages.some((p) => p.id === id || p.ig?.id === id)) ((c.broken = why), (hit = true));
  if (hit) writeConnections(list);
}

// ---- the sign-in ------------------------------------------------------------

/** Sign-ins started and not finished yet: nonce → where to go back to. Lives in this process; 15 minutes. */
const pending: Map<string, { origin: string; back: string; at: number }> = ((globalThis as { __ctMetaPending?: Map<string, { origin: string; back: string; at: number }> }).__ctMetaPending ??= new Map());

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

/** The page in the app to come back to after the sign-in: a path on this app only. */
function safeBack(back: string | null | undefined): string {
  return back && /^\/(?!\/|\\)[\w\-./?=&%]*$/.test(back) ? back : '/settings?tab=meta';
}

/** Facebook's sign-in page for our Meta app; `origin` is this app as the browser sees it (http://192.168.1.5:3210). */
export function startUrl(origin: string, back?: string | null): string {
  const meta = readMeta();
  if (!meta) throw new Error('Save the Meta app first: Settings › Meta app.');
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > 15 * 60_000) pending.delete(k);
  const nonce = randomBytes(16).toString('hex');
  pending.set(nonce, { origin, back: safeBack(back), at: now });
  const state = b64url(JSON.stringify({ r: origin, n: nonce }));
  const q = new URLSearchParams({ client_id: meta.appId, redirect_uri: REDIRECT_URL(), state, response_type: 'code', scope: SCOPES.join(',') });
  return `https://www.facebook.com/v23.0/dialog/oauth?${q}`;
}

async function graph<T>(pathAndQuery: string, token?: string): Promise<T> {
  const url = `${GRAPH}/${pathAndQuery}${token ? `${pathAndQuery.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}` : ''}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!r.ok || j.error) {
    const e = new Error(j.error?.message ?? `Meta answered ${r.status}`) as Error & { code?: number };
    e.code = j.error?.code;
    throw e;
  }
  return j;
}

interface PageRow {
  id: string;
  name: string;
  username?: string;
  access_token: string;
  followers_count?: number;
  fan_count?: number;
  instagram_business_account?: { id: string; username?: string; followers_count?: number };
}

/**
 * Finish the sign-in: check the state, trade the code for a long-lived token,
 * read the Pages and their Instagram accounts, save. Returns where to send the
 * browser and what was connected.
 */
export async function finish(code: string | null, state: string | null, error: string | null): Promise<{ back: string; connection?: MetaConnection; error?: string }> {
  let nonce = '';
  try {
    nonce = String(JSON.parse(Buffer.from(state ?? '', 'base64url').toString('utf8')).n ?? '');
  } catch {
    /* checked below */
  }
  const p = pending.get(nonce);
  if (!p) return { back: '/settings?tab=meta', error: 'This sign-in was not started here, or took more than 15 minutes. Press Connect again.' };
  pending.delete(nonce);
  if (error || !code) return { back: p.back, error: error === 'access_denied' ? 'The Facebook sign-in was cancelled.' : `Facebook did not connect (${error ?? 'no code'}).` };
  const meta = readMeta();
  if (!meta) return { back: p.back, error: 'The Meta app was removed meanwhile: save it again in Settings › Meta app.' };
  try {
    const short = await graph<{ access_token: string }>(
      `oauth/access_token?${new URLSearchParams({ client_id: meta.appId, client_secret: meta.appSecret, redirect_uri: REDIRECT_URL(), code })}`,
    );
    const long = await graph<{ access_token: string; expires_in?: number }>(
      `oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: meta.appId, client_secret: meta.appSecret, fb_exchange_token: short.access_token })}`,
    );
    const me = await graph<{ id: string; name: string }>('me?fields=id,name', long.access_token);
    const rows = await graph<{ data: PageRow[] }>(
      'me/accounts?limit=100&fields=id,name,username,access_token,followers_count,fan_count,instagram_business_account{id,username,followers_count}',
      long.access_token,
    );
    const pages: MetaPage[] = rows.data.map((r) => ({
      id: r.id,
      name: r.name,
      username: r.username ?? null,
      token: r.access_token,
      followers: r.followers_count ?? r.fan_count ?? null,
      ig: r.instagram_business_account?.username ? { id: r.instagram_business_account.id, username: r.instagram_business_account.username, followers: r.instagram_business_account.followers_count ?? null } : null,
    }));
    const connection: MetaConnection = {
      fbUserId: me.id,
      fbUserName: me.name,
      connectedAt: Date.now(),
      userTokenExpires: long.expires_in ? Date.now() + long.expires_in * 1000 : null,
      pages,
      broken: null,
    };
    writeConnections([...readConnections().filter((c) => c.fbUserId !== me.id), connection]);
    return { back: p.back, connection };
  } catch (err) {
    return { back: p.back, error: `Meta refused the connection: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// ---- matching our channels ----------------------------------------------------

const bare = (s: string) => s.replace(/^@/, '').toLowerCase();

/** The Page (Facebook) or Instagram account behind one of our channels, with the token to read it. */
export function sourceFor(
  c: { platform: string; handle: string },
  opts: { broken?: boolean } = {},
): { kind: 'facebook'; page: MetaPage; broken: string | null } | { kind: 'instagram'; page: MetaPage; ig: NonNullable<MetaPage['ig']>; broken: string | null } | null {
  const h = bare(c.handle);
  for (const conn of readConnections()) {
    if (conn.broken && !opts.broken) continue;
    for (const page of conn.pages) {
      if (c.platform === 'instagram' && page.ig && bare(page.ig.username) === h) return { kind: 'instagram', page, ig: page.ig, broken: conn.broken };
      if (c.platform === 'facebook' && (page.id === h || (page.username && bare(page.username) === h))) return { kind: 'facebook', page, broken: conn.broken };
    }
  }
  return null;
}

/** Any connected Instagram account: Business Discovery reads other public business accounts through it. */
export function anyInstagram(): { page: MetaPage; ig: NonNullable<MetaPage['ig']> } | null {
  for (const conn of readConnections()) {
    if (conn.broken) continue;
    for (const page of conn.pages) if (page.ig) return { page, ig: page.ig };
  }
  return null;
}

/**
 * How the app reads a channel's videos: by itself with yt-dlp (TikTok, YouTube),
 * through a Meta connection (one of our Pages or Instagram accounts), through
 * ScrapeCreators (any public profile, lib/channels/scrapecreators.ts), through
 * Meta's Business Discovery (another Instagram business account: likes and
 * comments, no views), or by hand (videos added by link).
 */
export type ReadMode = 'scan' | 'meta' | 'scrapecreators' | 'meta-likes' | 'hand';

export function readMode(c: { platform: string; handle: string }): ReadMode {
  if (c.platform === 'tiktok' || c.platform === 'youtube') return 'scan';
  if (sourceFor(c)) return 'meta';
  if (scConfigured()) return 'scrapecreators';
  if (c.platform === 'instagram' && anyInstagram()) return 'meta-likes';
  return 'hand';
}

/** For the page: who is connected, their Pages and Instagram accounts; never a token. */
export function publicConnections() {
  return readConnections().map((c) => ({
    fbUserId: c.fbUserId,
    fbUserName: c.fbUserName,
    connectedAt: c.connectedAt,
    broken: c.broken,
    pages: c.pages.map((p) => ({ id: p.id, name: p.name, username: p.username, followers: p.followers, ig: p.ig ? { username: p.ig.username, followers: p.ig.followers } : null })),
  }));
}
