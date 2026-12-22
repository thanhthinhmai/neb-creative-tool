import { createHash, randomUUID } from 'node:crypto';
import { connectFailed } from './netError';
import path from 'node:path';
import { readJson, writeJson } from './accounts/jsonFile';
import { clearAll, forget, markNeedsLogin, noteFailure, noteStrike, noteSuccess, pickOrder, restNow, retryAfterMs } from './accounts/health';
import { profileDir } from './browser/chrome';
import { assignProxy, fetchFor, ProxyDown } from './proxy/proxy';
import { logSwitch } from './accounts/events';
import { countKeyCall } from './accounts/usage';

/**
 * API keys added on the Accounts page ("+ New account"), kept on this computer
 * next to the browser profiles (like the ChatGPT and Claude sign-ins), never in
 * the database and never sent back to the page in full.
 *
 * A provider can have several keys (several accounts). Calls go to the first
 * key in the list that can be used; when a service answers that the key is
 * refused, out of quota or rate limited (401/402/403/429), that is recorded in
 * the shared account health (lib/accounts/health.ts — a refused key needs
 * attention, no credits rests 30 min or until the reset, a rate limit rests a
 * growing while) and the same request goes to the next key. Each key can go
 * out through its own proxy (lib/proxy). .env.local's key, when set,
 * comes after the saved ones. Read on every use (cached by the file's change
 * time), so the server and the worker pick up a change without a restart.
 */

export const API_KEY_PROVIDERS = {
  anthropic: {
    env: 'ANTHROPIC_API_KEY',
    name: 'Claude API',
    use: 'The AI Copywriter; the planner, Social analysis, QC and copy when the Claude plan is not signed in. Billed per token.',
    placeholder: 'sk-ant-…',
    link: 'https://console.anthropic.com/settings/keys',
    /** A key can belong to a Claude-compatible proxy (9router…): it keeps that server's address. */
    baseUrl: { vendor: 'Anthropic', example: 'https://api.example.com' },
  },
  openai: {
    env: 'OPENAI_API_KEY',
    name: 'OpenAI API',
    use: 'gpt-image images (pick it as a run’s image model). Billed per image.',
    placeholder: 'sk-…',
    link: 'https://platform.openai.com/api-keys',
    /** A key can belong to an OpenAI-compatible proxy (9router, nexusmmo…): it keeps that server's address. */
    baseUrl: { vendor: 'OpenAI', example: 'https://api.nexusmmo.store/v1' },
  },
  elevenlabs: {
    env: 'ELEVENLABS_API_KEY',
    name: 'ElevenLabs',
    use: 'Voice-over, script voice and transcription of reference videos.',
    placeholder: 'sk_…',
    link: 'https://elevenlabs.io/app/settings/api-keys',
  },
  fal: {
    env: 'FAL_KEY',
    name: 'fal',
    use: 'Video clips on fal (start + end frame). Billed by fal.',
    placeholder: 'key-id:key-secret',
    link: 'https://fal.ai/dashboard/keys',
  },
  grok: {
    env: 'GROK_VIDEO_API_KEY',
    name: 'Grok video (xAI)',
    use: 'Grok Imagine video clips, start + last frame: xAI, a proxy, or Seedvis (Base URL https://seedvis.com/api/v1).',
    placeholder: 'xai-…',
    link: 'https://console.x.ai',
    /** A key can belong to an OpenAI-style proxy that serves Grok (9router…): it keeps that server's address. */
    baseUrl: { vendor: 'xAI', example: 'https://api.example.com/v1' },
  },
  gemini: {
    env: 'GEMINI_API_KEY',
    name: 'Gemini API (Veo)',
    use: 'Veo 3.1 video clips and Nano Banana images through the Gemini API (pick "Gemini API · …" as a run’s video or image model). A real Google key: leave Base URL empty. Billed by Google.',
    placeholder: 'AIza…',
    link: 'https://aistudio.google.com/apikey',
    /** A key can belong to a proxy that serves Veo OpenAI-style (9router, nexusmmo…): it keeps that server's address. */
    baseUrl: { vendor: 'Google AI Studio', example: 'https://api.nexusmmo.store/v1' },
  },
  flowapi: {
    env: 'FLOW_API_KEY',
    name: 'Google Flow API',
    use: 'Google Flow (Veo / Omni) video clips through a Flow API service, no browser (pick "Google Flow API" as a run’s video model). Billed by that service.',
    placeholder: 'sk-…',
    link: '',
    /** No default server: the service's own address (FLOW_API_BASE_URL fills it in when set). */
    baseUrl: { vendor: 'the Flow API service', example: 'https://api.example.com/v1', required: true },
  },
  etsy: {
    env: 'ETSY_API_KEY',
    name: 'Etsy API',
    use: 'Reads Etsy product pages (title, photos) for Static Ads without a browser.',
    placeholder: 'keystring:shared_secret',
    link: 'https://www.etsy.com/developers/your-apps',
  },
} as const;

export type ApiKeyProvider = keyof typeof API_KEY_PROVIDERS;
export type EnvName = (typeof API_KEY_PROVIDERS)[ApiKeyProvider]['env'];

/** Can a key of this provider have a server of its own (a proxy's)? */
export const takesBaseUrl = (provider: ApiKeyProvider): boolean => 'baseUrl' in API_KEY_PROVIDERS[provider];

/** Keys per provider. */
export const MAX_KEYS = 10;

interface SavedKey {
  id: string;
  key: string;
  label: string | null;
  /** The server this key belongs to (…/v1), when not the provider's default. */
  baseUrl?: string | null;
  addedAt: number;
}

interface Store {
  version: 2;
  keys: Partial<Record<EnvName, SavedKey[]>>;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'api-keys.json');

function read(): Store {
  const raw = readJson<Record<string, unknown> | null>(file(), () => null);
  if (!raw) return { version: 2, keys: {} };
  if (raw.version === 2) return { version: 2, keys: (raw.keys as Store['keys']) ?? {} };
  // The first version kept one key per name: { ENV_NAME: "key" }. Ids are made from the key, so they stay the same between reads.
  return {
    version: 2,
    keys: Object.fromEntries(
      Object.entries(raw)
        .filter(([, v]) => typeof v === 'string' && v)
        .map(([k, v]) => [k, [{ id: print(v as string), key: v as string, label: null, addedAt: 0 }]]),
    ),
  };
}

function write(store: Store): void {
  writeJson(file(), store, 0o600);
}

const print = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);

/**
 * An API root (…/v1). A proxy's dashboard shows the full endpoint
 * (…/v1/images/generations), and pasting that doubled the path on every
 * call; the endpoint part is cut off so either form works.
 */
export function apiRoot(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(images\/(generations|edits)|videos\/generations|chat\/completions|models)$/, '');
}

/** The server for OpenAI keys added without a Base URL of their own. */
export const defaultOpenAiBase = () => apiRoot(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1');

/** Google's own Gemini API (keys added without a Base URL; GEMINI_BASE_URL overrides). */
export const defaultGeminiBase = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').trim().replace(/\/+$/, '').replace(/\/v1(beta)?$/, '');

/** Does this server speak Google's own Gemini API (not an OpenAI-style proxy)? */
export const isGoogleGemini = (server: string): boolean => {
  try {
    return /(^|\.)googleapis\.com$/i.test(new URL(server).hostname);
  } catch {
    return false;
  }
};

/** The server for Flow API keys added without a Base URL of their own: FLOW_API_BASE_URL, else none (the key needs one). */
export const defaultFlowApiBase = (): string | null => (process.env.FLOW_API_BASE_URL ? apiRoot(process.env.FLOW_API_BASE_URL) : null);

/** The server for Grok keys added without a Base URL of their own: xAI. */
export const defaultGrokBase = () => apiRoot(process.env.GROK_VIDEO_BASE_URL || 'https://api.x.ai/v1');

/**
 * A Claude server's root, without /v1: the SDK adds /v1/messages itself. A
 * proxy's page often shows …/v1 or …/v1/messages; either form works.
 */
export function anthropicRoot(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1(\/(messages|models))?$/, '');
}

/** The server for Claude keys added without a Base URL of their own. */
export const defaultAnthropicBase = () => anthropicRoot(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com');

/** A Base URL typed on the Accounts page, checked and trimmed; null for none. */
export function cleanBaseUrl(input: unknown, provider?: ApiKeyProvider): string | null {
  if (typeof input !== 'string' || !input.trim()) return null;
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new Error('The Base URL is not a web address (e.g. https://api.example.com/v1).');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The Base URL must start with https:// or http://.');
  return provider === 'anthropic' ? anthropicRoot(u.toString()) : apiRoot(u.toString());
}

/** The server a saved key belongs to, or null for the provider's default. */
export function keyBaseUrl(name: EnvName, key: string): string | null {
  return read().keys[name]?.find((k) => k.key === key)?.baseUrl ?? null;
}

/** A key's account id for health and proxies (lib/accounts/health.ts, lib/proxy). Never the key itself. */
export const keyAccountId = (key: string) => `key:${print(key)}`;

/**
 * A provider's keys in the order calls try them: saved (in the list's order),
 * then .env.local's. Keys turned off or refused for good are left out;
 * resting ones go last, soonest back first (a refused call costs nothing, so a
 * single key is still tried).
 */
export function keyChain(...names: EnvName[]): string[] {
  const store = read();
  const all: string[] = [];
  for (const name of names) {
    for (const k of store.keys[name] ?? []) all.push(k.key);
    const env = process.env[name];
    if (env) all.push(env);
  }
  const unique = [...new Set(all)];
  const { order, blocked } = pickOrder(unique, keyAccountId);
  const resting = blocked
    .filter((b) => b.kind === 'rest')
    .map((b) => b.item)
    .sort((a, b) => (restNow(keyAccountId(a))?.until ?? 0) - (restNow(keyAccountId(b))?.until ?? 0));
  return [...order, ...resting];
}

/** Every key of a provider, usable or not (for lookups that only read, e.g. which account owns a voice). */
export function allKeys(name: EnvName): string[] {
  const store = read();
  const env = process.env[name];
  return [...new Set([...(store.keys[name] ?? []).map((k) => k.key), ...(env ? [env] : [])])];
}

/** The key to use now: the first of the chain. */
export function apiKey(name: EnvName): string | undefined {
  return keyChain(name)[0];
}

/** Statuses that are about the key's account, not the request: another key can do it. */
export const ACCOUNT_STATUS = new Set([401, 402, 403, 429]);

const QUOTA_WORDS = /quota|credit|balance|exceeded|insufficient|billing|payment|limit reached/i;

/**
 * A key that works but may not do this one thing ("missing the permission
 * models_read"): about the request, not the key. Seen with ElevenLabs keys
 * made for speech only — marking them refused stopped every voice-over.
 */
const MISSING_PERMISSION =
  /missing (the )?permission|missing_permissions|lacks? (the )?permission|does not have (the )?(required )?permission|insufficient (scope|permissions)|not (allowed|permitted|authori[sz]ed) to use (the |this )?model|kh[oô]ng [dđ][uư][oợ]c c[aấ]p quy[eề]n/i;

/** Record a refusal against a key: refused for good (401), out of credits (402/403/quota), or rate limited (429). */
function noteRefusal(key: string, res: Response, body: string): void {
  const id = keyAccountId(key);
  const reason = body.replace(/\s+/g, ' ').slice(0, 160);
  if (res.status === 401 && !QUOTA_WORDS.test(body)) {
    markNeedsLogin(id, `Key refused (401)${reason ? `: ${reason}` : ''}`);
    return;
  }
  if (res.status === 429 && !/insufficient_quota|billing|credit/i.test(body)) {
    noteFailure(id, { kind: 'rate', status: 429, reason: reason || 'rate limited', retryAfterMs: retryAfterMs(res) });
    noteStrike(id, 'rate limited');
    return;
  }
  noteFailure(id, { kind: 'quota', status: res.status, reason: reason || 'out of credits', retryAfterMs: retryAfterMs(res) });
}

// ElevenLabs tells how many characters are left: a key that has none rests until its reset.
const elRoom = new Map<string, number>();
async function elevenLabsRoom(key: string, f: typeof fetch): Promise<void> {
  if ((elRoom.get(key) ?? 0) > Date.now()) return;
  elRoom.set(key, Date.now() + 10 * 60_000);
  try {
    const res = await f('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return; // a key without the user_read permission: unknown, used as is
    const s = (await res.json()) as { character_count?: number; character_limit?: number; next_character_count_reset_unix?: number };
    if (s.character_limit && (s.character_count ?? 0) >= s.character_limit) {
      noteFailure(keyAccountId(key), {
        kind: 'quota',
        reason: `no characters left (${s.character_count}/${s.character_limit})`,
        resetAt: s.next_character_count_reset_unix ? s.next_character_count_reset_unix * 1000 : null,
      });
    }
  } catch {
    /* unknown: used as is */
  }
}

/**
 * One request with the provider's keys: built for the first key — through that
 * key's proxy when it has one (`f`) — and when the answer is about the account
 * (refused, no credits, rate limited) built again for the next key. Only a
 * refusal moves on: the request was not run, so nothing is paid twice. The
 * last answer is returned as it came, so the caller's own error handling
 * still applies. `pin` uses one key only (a job polled on the key that
 * started it): its errors are returned, never recorded against the key.
 */
export async function keyedFetch(
  names: EnvName | EnvName[],
  build: (key: string, f: typeof fetch) => Promise<Response>,
  pinOrOptions?: string | { pin?: string; only?: (key: string) => boolean },
): Promise<{ res: Response; key: string }> {
  const list = Array.isArray(names) ? names : [names];
  const opts = typeof pinOrOptions === 'string' ? { pin: pinOrOptions } : (pinOrOptions ?? {});
  if (opts.pin) return { res: await build(opts.pin, await fetchFor(keyAccountId(opts.pin))), key: opts.pin };
  let chain = keyChain(...list);
  if (!chain.length) throw new Error(`${list.join(' / ')} is not set. Add the key on the Accounts page (+ New account).`);
  if (opts.only) {
    chain = chain.filter(opts.only);
    if (!chain.length) throw new Error(`${list.join(' / ')}: none of the keys that can do this is usable now.`);
  }
  if (list.includes('ELEVENLABS_API_KEY')) {
    for (const k of chain) await elevenLabsRoom(k, await fetchFor(keyAccountId(k)).catch(() => fetch));
    chain = keyChain(...list).filter((k) => !opts.only || opts.only(k));
  }
  let proxyError: unknown = null;
  let skipped: SkipKey | null = null;
  for (let i = 0; i < chain.length; i++) {
    const key = chain[i];
    let res: Response;
    try {
      res = await build(key, await fetchFor(keyAccountId(key)));
    } catch (err) {
      // The request cannot run on this key (e.g. the voice is not in its account); not held against the key.
      if (err instanceof SkipKey) {
        skipped = err;
        if (i + 1 < chain.length) logSwitch(keyAccountId(key), err.message.slice(0, 160));
        continue;
      }
      // The connection never opened (refused, no DNS, connect timeout): nothing was sent either.
      if (connectFailed(err) && i + 1 < chain.length) {
        proxyError = err;
        console.warn(`[keys] ${list[0]} key could not connect — trying the next key`);
        logSwitch(keyAccountId(key), 'could not connect');
        continue;
      }
      // This key's proxy is down: the request never left, so the next key may take it.
      if (err instanceof ProxyDown && i + 1 < chain.length) {
        proxyError = err;
        console.warn(`[keys] ${err.message.slice(0, 100)} — trying the next key`);
        logSwitch(keyAccountId(key), `its proxy is down: ${err.message.slice(0, 120)}`);
        continue;
      }
      throw err;
    }
    if (!ACCOUNT_STATUS.has(res.status)) {
      if (res.ok) {
        noteSuccess(keyAccountId(key));
        countKeyCall(keyAccountId(key));
      }
      return { res, key };
    }
    const body = await res
      .clone()
      .text()
      .catch(() => '');
    // A permission this key lacks: the next key may have it; this one is not marked.
    if (!MISSING_PERMISSION.test(body)) noteRefusal(key, res, body);
    if (i + 1 >= chain.length) return { res, key };
    console.warn(`[keys] a ${list[0]} key answered ${res.status}; trying the next key`);
    logSwitch(keyAccountId(key), `${list[0]} key answered ${res.status}`);
    await res.text().catch(() => '');
  }
  throw proxyError ?? (skipped ? new Error(skipped.message) : new Error(`${list.join(' / ')}: no key could be used.`));
}

/**
 * Thrown by a keyedFetch build when this one request cannot run on this key
 * (say, the voice exists only in another ElevenLabs account and cannot be
 * copied into this one). The next key is tried; the key is not marked.
 */
export class SkipKey extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkipKey';
  }
}

// ── The Accounts page ─────────────────────────────────────────────────────

export interface KeyRow {
  id: string;
  /** For the shared controls (health, on/off, proxy). */
  accountId: string;
  label: string | null;
  last4: string;
  source: 'saved' | 'env';
  /** The key's own server, when it has one. */
  baseUrl: string | null;
}

/** A provider's keys for the page: last 4 characters only, never the key. */
export function keyRows(provider: ApiKeyProvider): KeyRow[] {
  const env = API_KEY_PROVIDERS[provider].env;
  const store = read();
  const rows: KeyRow[] = (store.keys[env] ?? []).map((k) => ({
    id: k.id,
    accountId: keyAccountId(k.key),
    label: k.label,
    last4: k.key.slice(-4),
    source: 'saved',
    baseUrl: k.baseUrl ?? null,
  }));
  const fromEnv = process.env[env];
  if (fromEnv && !(store.keys[env] ?? []).some((k) => k.key === fromEnv)) {
    rows.push({ id: 'env', accountId: keyAccountId(fromEnv), label: '.env.local', last4: fromEnv.slice(-4), source: 'env', baseUrl: null });
  }
  return rows;
}

export function addKey(provider: ApiKeyProvider, key: string, label: string | null, baseUrl: string | null = null): void {
  const env = API_KEY_PROVIDERS[provider].env;
  const store = read();
  const list = store.keys[env] ?? [];
  if (list.some((k) => k.key === key) || process.env[env] === key) throw new Error('This key is already on the list.');
  if (list.length >= MAX_KEYS) throw new Error(`At most ${MAX_KEYS} keys per service.`);
  list.push({ id: randomUUID(), key, label: label?.trim() || null, ...(baseUrl ? { baseUrl } : {}), addedAt: Date.now() });
  store.keys[env] = list;
  write(store);
  // A key added (again) starts with a clean record, not a "cleared by hand" event.
  forget(keyAccountId(key));
}

export function removeKey(provider: ApiKeyProvider, id: string): void {
  const env = API_KEY_PROVIDERS[provider].env;
  const store = read();
  const gone = (store.keys[env] ?? []).find((k) => k.id === id);
  store.keys[env] = (store.keys[env] ?? []).filter((k) => k.id !== id);
  if (!store.keys[env]?.length) delete store.keys[env];
  write(store);
  if (gone) {
    forget(keyAccountId(gone.key));
    assignProxy(keyAccountId(gone.key), null);
  }
}

/** Move a saved key to the top of its list (tried first), rename it, or change its server. */
export function editKey(provider: ApiKeyProvider, id: string, change: { first?: boolean; label?: string | null; baseUrl?: string | null }): void {
  const env = API_KEY_PROVIDERS[provider].env;
  const store = read();
  const list = store.keys[env] ?? [];
  const k = list.find((x) => x.id === id);
  if (!k) throw new Error('No such key.');
  if (change.label !== undefined) k.label = change.label?.trim() || null;
  if (change.baseUrl !== undefined) {
    if (change.baseUrl) k.baseUrl = change.baseUrl;
    else delete k.baseUrl;
  }
  store.keys[env] = change.first ? [k, ...list.filter((x) => x !== k)] : list;
  write(store);
}

/** A resting key back in line at once (the user topped it up). */
export function wakeKey(provider: ApiKeyProvider, id: string): void {
  const env = API_KEY_PROVIDERS[provider].env;
  const k = id === 'env' ? process.env[env] : read().keys[env]?.find((x) => x.id === id)?.key;
  if (k) clearAll(keyAccountId(k));
}

/**
 * Ask the provider whether the key works, with a call that costs nothing.
 * ok:null = this provider has no free check; the key is saved unchecked.
 */
export async function testKey(provider: ApiKeyProvider, key: string, baseUrl: string | null = null): Promise<{ ok: boolean | null; detail: string }> {
  let lacks: string | null = null;
  // xAI answers a wrong key with 400 "Incorrect API key provided", not 401.
  let wrongKey = false;
  const call = async (url: string, headers: Record<string, string>) => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    const body = res.ok ? '' : await res.text().catch(() => '');
    if (MISSING_PERMISSION.test(body)) lacks = /permission\s+(\w+)/i.exec(body)?.[1] ?? 'a permission';
    if (res.status === 400 && /incorrect api key|invalid api key/i.test(body)) wrongKey = true;
    return res.status;
  };
  let status: number;
  try {
    switch (provider) {
      case 'anthropic':
        // A proxy may read the key from either header (as Claude Code sends it).
        status = await call(`${baseUrl ?? defaultAnthropicBase()}/v1/models?limit=1`, {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          ...(baseUrl ? { Authorization: `Bearer ${key}` } : {}),
        });
        break;
      case 'openai':
        // The server the images will go to: a proxy's keys are refused by api.openai.com.
        status = await call(`${baseUrl ?? defaultOpenAiBase()}/models`, { Authorization: `Bearer ${key}` });
        break;
      case 'elevenlabs':
        // Voices: the one permission every key that speaks has (models_read and user_read are often off).
        status = await call('https://api.elevenlabs.io/v1/voices?page_size=1', { 'xi-api-key': key });
        break;
      case 'grok':
        status = await call(`${baseUrl ?? defaultGrokBase()}/models`, { Authorization: `Bearer ${key}` });
        break;
      case 'etsy':
        status = await call('https://openapi.etsy.com/v3/application/openapi-ping', { 'x-api-key': key });
        break;
      case 'gemini': {
        const server = baseUrl ?? defaultGeminiBase();
        // Google's own API: the models list, free. A proxy: its OpenAI-style /models.
        status = isGoogleGemini(server)
          ? await call(`${server.replace(/\/v1(beta)?$/, '')}/v1beta/models?pageSize=1`, { 'x-goog-api-key': key })
          : await call(`${server}/models`, { Authorization: `Bearer ${key}` });
        // Google answers a wrong key with 400 API_KEY_INVALID.
        if (status === 400 && isGoogleGemini(server)) wrongKey = true;
        break;
      }
      case 'flowapi': {
        const server = baseUrl ?? defaultFlowApiBase();
        if (!server) return { ok: false, detail: 'A Flow API key needs its service’s Base URL (e.g. https://api.example.com/v1).' };
        status = await call(`${server}/models`, { Authorization: `Bearer ${key}` });
        // Not every service lists models: a 404 there says nothing about the key.
        if (status === 404) return { ok: null, detail: 'Saved. The service has no /models check — the first clip will tell.' };
        break;
      }
      default:
        return { ok: null, detail: 'Saved. fal has no free check — the first fal clip will tell.' };
    }
  } catch (err) {
    return { ok: null, detail: `Saved, but the check could not reach the service (${err instanceof Error ? err.message : String(err)}).` };
  }
  if (lacks) return { ok: null, detail: `Saved. The key works but lacks ${lacks}; calls that need it will fail.` };
  if (status === 401 || status === 403 || wrongKey) {
    if (!takesBaseUrl(provider)) return { ok: false, detail: `The service refused this key (${status}).` };
    const server =
      baseUrl ??
      (provider === 'anthropic' ? defaultAnthropicBase() : provider === 'grok' ? defaultGrokBase() : provider === 'flowapi' ? defaultFlowApiBase()! : provider === 'gemini' ? defaultGeminiBase() : defaultOpenAiBase());
    const hint = baseUrl ? '' : ' A key from a proxy (9router, nexusmmo…) needs that proxy’s Base URL.';
    return { ok: false, detail: `${new URL(server).host} refused this key (${status}).${hint}` };
  }
  if (status >= 200 && status < 300) return { ok: true, detail: 'Key works.' };
  return { ok: null, detail: `Saved; the check answered ${status}.` };
}
