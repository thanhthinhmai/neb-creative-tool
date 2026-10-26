import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { readJson, writeJson } from '../accounts/jsonFile';
import http from 'node:http';
import path from 'node:path';
import { pool } from '../db';
import { profileDir } from '../browser/chrome';
import { openSigninWindow } from '../browser/signin';
import { clearNeedsLogin, forget, markNeedsLogin } from '../accounts/health';
import { assignProxy, fetchFor } from '../proxy/proxy';

/** The account id of a slot in lib/accounts/health.ts and lib/proxy (health, proxy). */
export const codexId = (slot: number) => `codex:${slot}`;

/**
 * Sign in with ChatGPT the way the Codex CLI does — OAuth with PKCE against
 * auth.openai.com, the code returned to http://localhost:1455/auth/callback —
 * and keep the tokens in this app, so images can be asked of the ChatGPT
 * Codex endpoint directly (lib/codex/image.ts) instead of through the chat
 * page in a browser.
 *
 * The tokens are the user's account: kept in one file next to the browser
 * profiles (never in the repo, never logged), refreshed before they expire.
 * Using the Codex endpoint this way is the user's call on their own account.
 *
 * Several ChatGPT accounts can be signed in, in slots 1–5: slot 1 is
 * codex-auth.json (the first sign-in, as before), slot N codex-auth-N.json.
 * Images rotate over them (lib/codex/image.ts).
 */

const ISSUER = 'https://auth.openai.com';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const PORT = 1455;
const REDIRECT_URI = `http://localhost:${PORT}/auth/callback`;
const SCOPE = 'openid profile email offline_access';

export interface CodexTokens {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  accountId: string | null;
  email: string | null;
  plan: string | null;
  /** When the access token expires (ms). */
  expiresAt: number;
  savedAt: number;
}

export const MAX_CODEX_ACCOUNTS = 5;

const dir = () => path.dirname(profileDir('chatgpt'));
const file = (slot = 1) => path.join(dir(), slot <= 1 ? 'codex-auth.json' : `codex-auth-${slot}.json`);

/** The slots with a sign-in kept, lowest first. */
export async function codexSlots(): Promise<number[]> {
  const names = await readdir(dir()).catch(() => [] as string[]);
  return names
    .map((n) => (n === 'codex-auth.json' ? 1 : Number(/^codex-auth-(\d+)\.json$/.exec(n)?.[1] ?? 0)))
    .filter((n) => n >= 1 && n <= MAX_CODEX_ACCOUNTS)
    .sort((a, b) => a - b);
}

/** The first slot without a sign-in; null when all are taken. */
export async function freeCodexSlot(): Promise<number | null> {
  const taken = new Set(await codexSlots());
  for (let n = 1; n <= MAX_CODEX_ACCOUNTS; n++) if (!taken.has(n)) return n;
  return null;
}

function claims(jwt: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

function fromTokenResponse(t: { id_token?: string; access_token: string; refresh_token?: string }, previous?: CodexTokens | null): CodexTokens {
  const idToken = t.id_token ?? previous?.idToken ?? '';
  const id = claims(idToken);
  const auth = (id['https://api.openai.com/auth'] ?? {}) as Record<string, unknown>;
  const access = claims(t.access_token);
  const exp = typeof access.exp === 'number' ? access.exp * 1000 : Date.now() + 50 * 60_000;
  return {
    idToken,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? previous?.refreshToken ?? '',
    accountId: (auth.chatgpt_account_id as string | undefined) ?? previous?.accountId ?? null,
    email: (id.email as string | undefined) ?? previous?.email ?? null,
    plan: (auth.chatgpt_plan_type as string | undefined) ?? previous?.plan ?? null,
    expiresAt: exp,
    savedAt: Date.now(),
  };
}

/** A slot's tokens; without a slot, the first signed-in slot's. */
export async function readTokens(slot?: number): Promise<CodexTokens | null> {
  if (slot === undefined) {
    for (const n of await codexSlots()) {
      const t = await readTokens(n);
      if (t?.refreshToken) return t;
    }
    return null;
  }
  try {
    // Sealed with the vault key (lib/accounts/vault.ts); a plain older copy still reads.
    return readJson<CodexTokens | null>(file(slot), () => null);
  } catch {
    return null;
  }
}

async function writeTokens(slot: number, t: CodexTokens): Promise<void> {
  await mkdir(dir(), { recursive: true });
  writeJson(file(slot), t, 0o600);
}

/** Forget a slot's sign-in (and its usage, health and proxy); slot 1 by default. */
export async function codexSignOut(slot = 1): Promise<void> {
  await rm(file(slot), { force: true });
  forget(codexId(slot));
  assignProxy(codexId(slot), null);
  await rm(path.join(dir(), slot <= 1 ? 'codex-usage.json' : `codex-usage-${slot}.json`), { force: true });
}

/** Whether any account is signed in (email and plan of the first), and a sign-in waiting. */
export async function codexStatus(): Promise<{
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  expiresAt: number | null;
  login: 'idle' | 'waiting';
  loginSlot: number | null;
}> {
  const t = await readTokens();
  return {
    signedIn: Boolean(t?.refreshToken),
    email: t?.email ?? null,
    plan: t?.plan ?? null,
    expiresAt: t?.expiresAt ?? null,
    login: pending ? 'waiting' : 'idle',
    loginSlot: pending?.slot ?? null,
  };
}

// ── Sign in ───────────────────────────────────────────────────────────────

let pending: { server: http.Server; timer: NodeJS.Timeout; slot: number } | null = null;

function closePending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.server.close();
  pending = null;
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;padding:40px;max-width:520px"><h2>${title}</h2><p>${body}</p></body>`;

/**
 * Start a sign-in: listen on localhost:1455 for the callback and return the
 * URL to open. The user signs in to ChatGPT there; the code comes back to the
 * listener, is exchanged for tokens and saved. One sign-in at a time; it gives
 * up after ten minutes.
 *
 * slot: which account to sign in to; without it, the first free slot (adding
 * an account). A sign-in to an account already kept in another slot is refused.
 */
export async function startCodexLogin(slot?: number): Promise<{ url: string; slot: number; opened: boolean; proxyName: string | null }> {
  closePending();
  const target = slot ?? (await freeCodexSlot());
  if (!target || target < 1 || target > MAX_CODEX_ACCOUNTS) throw new Error(`At most ${MAX_CODEX_ACCOUNTS} ChatGPT accounts can be signed in.`);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    if (url.pathname !== '/auth/callback') {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
      res.end(
        page(
          'Sign-in failed',
          url.searchParams.get('error_description') ?? 'The answer from ChatGPT did not match this sign-in. Start again from the Accounts page.',
        ),
      );
      return;
    }
    try {
      // The exchange already goes out through the account's proxy, like every later request of it.
      const r = await (
        await fetchFor(codexId(target))
      )(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: url.searchParams.get('code')!,
          redirect_uri: REDIRECT_URI,
          client_id: CLIENT_ID,
          code_verifier: verifier,
        }),
      });
      if (!r.ok) throw new Error(`token exchange ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const tokens = fromTokenResponse(await r.json());
      const twin = await sameAccountSlot(tokens, target);
      if (twin) {
        res.end(
          page(
            'Already connected',
            `${tokens.email ?? 'This ChatGPT account'} is already signed in here (account ${twin}). Sign in with a different ChatGPT account to add one.`,
          ),
        );
        return;
      }
      await writeTokens(target, tokens);
      clearNeedsLogin(codexId(target));
      res.end(page('Signed in', `ChatGPT${tokens.email ? ` (${tokens.email})` : ''} is connected to Creative Tool. You can close this tab.`));
    } catch (err) {
      res.end(page('Sign-in failed', err instanceof Error ? err.message : String(err)));
    } finally {
      setTimeout(closePending, 500);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) =>
      reject(err.code === 'EADDRINUSE' ? new Error(`Port ${PORT} is in use (is the Codex CLI signing in?). Close it and try again.`) : err),
    );
    server.listen(PORT, '127.0.0.1', () => resolve());
  });
  pending = { server, timer: setTimeout(closePending, 10 * 60_000), slot: target };

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    id_token_add_organizations: 'true',
    codex_cli_simplified_flow: 'true',
    state,
    originator: 'codex_cli_rs',
  });
  const url = `${ISSUER}/oauth/authorize?${params}`;
  // With a proxy on this slot the sign-in opens in a window going through it (lib/browser/signin.ts):
  // the same IP signs in as later works. Its callback to localhost:1455 is not proxied, so it still arrives.
  try {
    const w = await openSigninWindow(codexId(target), url);
    return { url, slot: target, opened: w.opened, proxyName: w.proxyName };
  } catch (err) {
    closePending();
    throw err;
  }
}

/** The slot "+ Add another ChatGPT account" would sign in to (its proxy is picked first); null when full. */
export const nextCodexSlot = freeCodexSlot;

/** Another slot signed in to the same ChatGPT user (same email; same account id when no email). */
async function sameAccountSlot(t: CodexTokens, except: number): Promise<number | null> {
  for (const other of await codexSlots()) {
    if (other === except) continue;
    const o = await readTokens(other);
    if (!o?.refreshToken) continue;
    const same = t.email && o.email ? t.email.toLowerCase() === o.email.toLowerCase() : Boolean(t.accountId && o.accountId === t.accountId);
    if (same) return other;
  }
  return null;
}

// ── Using the tokens ──────────────────────────────────────────────────────

/** A refresh rotates the refresh token: one process at a time per account, across processes. */
const refreshLock = (slot: number): [number, number] => [4243, slot];

/** The token endpoint's answer that means the sign-in is gone for good (not a passing fault). */
const DEAD_SIGN_IN = /invalid_grant|refresh_token_reused|refresh_token_expired|invalid_request|token_revoked/i;

async function refresh(slot: number, current: CodexTokens, force = false): Promise<CodexTokens> {
  const client = await pool.connect();
  const lock = refreshLock(slot);
  try {
    await client.query('select pg_advisory_lock($1, $2)', lock);
    // Another process may have refreshed while this one waited.
    const latest = (await readTokens(slot)) ?? current;
    // Forced (the endpoint refused the access token): unless another process just refreshed it.
    if (force ? latest.accessToken !== current.accessToken : latest.expiresAt - Date.now() > 5 * 60_000) return latest;
    const r = await (
      await fetchFor(codexId(slot))
    )(`${ISSUER}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: latest.refreshToken, scope: 'openid profile email' }),
    });
    if (!r.ok) {
      const text = (await r.text()).slice(0, 200);
      // Revoked or reused: out of rotation until signed in again (no retrying a dead sign-in).
      if (r.status === 400 || r.status === 401 || DEAD_SIGN_IN.test(text)) markNeedsLogin(codexId(slot), 'ChatGPT sign-in expired: sign in again');
      throw new Error(
        `${CODEX_SIGNED_OUT} ChatGPT sign-in${latest.email ? ` (${latest.email})` : ''} expired (${r.status}). Sign in again on the Accounts page. ${text}`,
      );
    }
    const next = fromTokenResponse(await r.json(), latest);
    await writeTokens(slot, next);
    return next;
  } finally {
    await client.query('select pg_advisory_unlock($1, $2)', lock).catch(() => {});
    client.release();
  }
}

/** Starts the error of an account whose sign-in is gone: another account can take the job. */
export const CODEX_SIGNED_OUT = '[ChatGPT direct: signed out]';

/**
 * A slot's tokens good for the next few minutes, refreshed when needed;
 * without a slot, the first signed-in one. force: refresh now (the endpoint
 * refused the access token).
 */
export async function codexTokens(slot?: number, force = false): Promise<CodexTokens> {
  const n = slot ?? (await codexSlots())[0] ?? 1;
  const t = await readTokens(n);
  if (!t?.refreshToken) throw new Error(`${CODEX_SIGNED_OUT} ChatGPT (direct) is not signed in. Open Accounts → ChatGPT · direct and sign in.`);
  if (!force && t.expiresAt - Date.now() > 5 * 60_000) return t;
  return refresh(n, t, force);
}
