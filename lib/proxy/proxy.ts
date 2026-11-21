import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { resourcesDir } from '../paths';
import { ProxyAgent, type Dispatcher } from 'undici';
import { logEvent } from '../accounts/events';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';

/**
 * Proxies per account: each account can go out through its own proxy, so
 * several accounts of one service do not all come from this computer's IP.
 *
 * A proxy is added once on the Accounts page (http or socks5, with or without
 * a user and password) and given to any accounts. Everything an account does
 * then goes through it — its Chrome window (Flow, ChatGPT), Claude Code
 * (Claude · plan), and the app's own requests (Codex, API keys) — via a
 * small local forwarder (scripts/proxy-forwarder.mjs, one per proxy, on
 * 127.0.0.1). Never around it: when the proxy is down, the account's jobs
 * fail instead of going out directly.
 *
 * Kept next to the browser profiles; the passwords never go back to the page.
 *
 * The IP each proxy shows is watched: a proxy in use is checked again when
 * its last check is over 10 minutes old (when an account's traffic goes
 * through it, and while the Accounts page or the banner is open). A check
 * that sees a different IP than the one before records the change — a
 * rotating proxy makes its accounts jump between IPs, which is what the
 * proxies are there to avoid — until it is acknowledged on the page.
 */

export interface ProxyCheck {
  ok: boolean;
  ip: string | null;
  ms: number | null;
  error: string | null;
  at: number;
}

export interface IpChange {
  from: string;
  to: string;
  at: number;
  acknowledged: boolean;
}

export interface ProxyEntry {
  id: string;
  name: string;
  /** Normalised: scheme://user:pass@host:port */
  url: string;
  /** The local forwarder's port. */
  port: number;
  addedAt: number;
  check?: ProxyCheck | null;
  /** The last checks, oldest first. */
  history?: { ok: boolean; ip: string | null; at: number }[];
  /** The last time its IP changed between two working checks. */
  ipChange?: IpChange | null;
  /** Its IP is this computer's own: it hides nothing. */
  sameAsOwn?: boolean;
}

/** Checks kept per proxy. */
const HISTORY = 10;
/** A proxy in use is checked again after this long. */
export const RECHECK_MS = 10 * 60_000;

interface Store {
  proxies: ProxyEntry[];
  /** account id (see lib/accounts/health.ts) → proxy id */
  assign: Record<string, string>;
}

const BASE_PORT = 9500;
const root = () => path.dirname(profileDir('flow'));
const file = () => path.join(root(), 'proxies.json');

function read(): Store {
  const s = readJson<Partial<Store>>(file(), () => ({ proxies: [], assign: {} }));
  return { proxies: s.proxies ?? [], assign: s.assign ?? {} };
}

function write(store: Store): void {
  writeJson(file(), store, 0o600);
}

/**
 * Accepts the usual ways a proxy is written:
 * http://user:pass@host:port · socks5://host:port · host:port · host:port:user:pass · user:pass@host:port
 */
export function normaliseProxy(input: string): string {
  let s = input.trim();
  if (!s) throw new Error('Empty proxy.');
  if (!/^[a-z0-9]+:\/\//i.test(s)) {
    const parts = s.split(':');
    if (!s.includes('@') && parts.length === 4) s = `${parts[2]}:${parts[3]}@${parts[0]}:${parts[1]}`;
    s = `http://${s}`;
  }
  const u = new URL(s);
  const scheme = u.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5', 'socks5h', 'socks'].includes(scheme)) throw new Error(`Unsupported proxy type "${scheme}" (use http or socks5).`);
  if (!u.hostname || !u.port) throw new Error('The proxy needs a host and a port.');
  const kind = scheme.startsWith('socks') ? 'socks5' : 'http';
  const cred = u.username ? `${u.username}${u.password ? `:${u.password}` : ''}@` : '';
  return `${kind}://${cred}${u.hostname}:${u.port}`;
}

/** host:port and the scheme, for the page — never the password. */
export function maskProxy(url: string): string {
  const u = new URL(url);
  // The user name is part of the proxy's sign-in too: its first characters only.
  const user = decodeURIComponent(u.username);
  return `${u.protocol}//${user ? `${user.slice(0, 3)}•••:•••@` : ''}${u.hostname}:${u.port}`;
}

const hashOf = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 16);

export function listProxies(): { proxies: ProxyEntry[]; assign: Record<string, string> } {
  return read();
}

export function addProxy(input: string, name: string | null): ProxyEntry {
  const url = normaliseProxy(input);
  const store = read();
  if (store.proxies.some((p) => p.url === url)) throw new Error('This proxy is already on the list.');
  const taken = new Set(store.proxies.map((p) => p.port));
  let port = BASE_PORT;
  while (taken.has(port)) port++;
  const entry: ProxyEntry = {
    id: randomUUID(),
    name: name?.trim() || maskProxy(url).replace(/^.*@|^[a-z0-9]+:\/\//, ''),
    url,
    port,
    addedAt: Date.now(),
    check: null,
  };
  store.proxies.push(entry);
  write(store);
  return entry;
}

export function editProxy(id: string, change: { name?: string; url?: string }): void {
  const store = read();
  const p = store.proxies.find((x) => x.id === id);
  if (!p) throw new Error('No such proxy.');
  if (change.name !== undefined) p.name = change.name.trim() || p.name;
  if (change.url) {
    p.url = normaliseProxy(change.url);
    // A different proxy: its old IPs say nothing about the new one.
    p.check = null;
    p.history = [];
    p.ipChange = null;
    p.sameAsOwn = false;
  }
  write(store);
}

/** Remove a proxy; the accounts that used it go back to no proxy. */
export function removeProxy(id: string): string[] {
  const store = read();
  store.proxies = store.proxies.filter((p) => p.id !== id);
  const freed = Object.entries(store.assign)
    .filter(([, pid]) => pid === id)
    .map(([acc]) => acc);
  for (const acc of freed) delete store.assign[acc];
  write(store);
  return freed;
}

export function assignProxy(accountId: string, proxyId: string | null): void {
  const store = read();
  if (proxyId && !store.proxies.some((p) => p.id === proxyId)) throw new Error('No such proxy.');
  if (proxyId) store.assign[accountId] = proxyId;
  else delete store.assign[accountId];
  write(store);
}

export function proxyOf(accountId: string): ProxyEntry | null {
  const store = read();
  const pid = store.assign[accountId];
  return pid ? (store.proxies.find((p) => p.id === pid) ?? null) : null;
}

/** Thrown when an account's proxy cannot be reached: its jobs stop rather than go out directly. */
export class ProxyDown extends Error {
  constructor(name: string, why: string) {
    super(
      `Proxy "${name}" is not working (${why}). The account's jobs wait for it rather than go out from this computer's own IP — fix it or take it off the account on the Accounts page.`,
    );
    this.name = 'ProxyDown';
  }
}

async function forwarderHash(port: number): Promise<{ hash: string; pid: number } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__forwarder`, { signal: AbortSignal.timeout(800) });
    return res.ok ? ((await res.json()) as { hash: string; pid: number }) : null;
  } catch {
    return null;
  }
}

const starting = new Map<number, Promise<void>>();

/** The proxy's local forwarder, started (or replaced when the proxy changed). */
export async function ensureForwarder(p: ProxyEntry): Promise<string> {
  const local = `http://127.0.0.1:${p.port}`;
  const want = hashOf(p.url);
  const now = await forwarderHash(p.port);
  if (now?.hash === want) return local;
  let job = starting.get(p.port);
  if (!job) {
    job = (async () => {
      if (now?.pid) {
        try {
          process.kill(now.pid);
        } catch {
          /* already gone */
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      const child = spawn(process.execPath, [path.join(resourcesDir(), 'scripts', 'proxy-forwarder.mjs')], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, FORWARDER_PORT: String(p.port), FORWARDER_UPSTREAM: p.url, FORWARDER_HASH: want },
      });
      child.unref();
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if ((await forwarderHash(p.port))?.hash === want) return;
        await new Promise((r) => setTimeout(r, 150));
      }
      throw new ProxyDown(p.name, 'its local forwarder did not start');
    })().finally(() => starting.delete(p.port));
    starting.set(p.port, job);
  }
  await job;
  return local;
}

/** The local proxy URL an account's traffic goes to; null when the account has no proxy. */
export async function proxyUrlFor(accountId: string): Promise<string | null> {
  const p = proxyOf(accountId);
  if (!p) return null;
  const local = await ensureForwarder(p);
  watchProxy(p);
  return local;
}

const agents = new Map<string, ProxyAgent>();

/** The undici dispatcher for an account's requests; undefined without a proxy. */
export async function dispatcherFor(accountId: string): Promise<Dispatcher | undefined> {
  const local = await proxyUrlFor(accountId);
  if (!local) return undefined;
  let a = agents.get(local);
  if (!a) agents.set(local, (a = new ProxyAgent(local)));
  return a;
}

/**
 * fetch for an account: through its proxy when it has one, else the plain
 * fetch. A request the proxy itself refuses (the forwarder's 502 "proxy: …")
 * is thrown as ProxyDown, never retried directly.
 */
export async function fetchFor(accountId: string): Promise<typeof fetch> {
  const p = proxyOf(accountId);
  if (!p) return fetch;
  const dispatcher = await dispatcherFor(accountId);
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      return await fetch(input, { ...init, dispatcher } as RequestInit);
    } catch (err) {
      if (init?.signal?.aborted) throw err;
      const cause = (err as { cause?: { message?: string } })?.cause?.message ?? (err instanceof Error ? err.message : String(err));
      // undici reports a tunnel the proxy refused as "Request was cancelled".
      if (/proxy|ECONNREFUSED 127\.0\.0\.1|tunnel|Request was cancelled/i.test(cause)) throw new ProxyDown(p.name, cause.slice(0, 120));
      throw err;
    }
  }) as typeof fetch;
}

/** The environment for a child process (Claude Code) of an account: its proxy, and nothing local proxied. */
export async function proxyEnvFor(accountId: string): Promise<Record<string, string>> {
  const local = await proxyUrlFor(accountId);
  if (!local) return {};
  return { HTTPS_PROXY: local, HTTP_PROXY: local, https_proxy: local, http_proxy: local, NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1' };
}

/** Check a proxy: the IP the world sees through it, and how long it took. Records its IP history and any change. */
export async function testProxy(id: string): Promise<ProxyCheck> {
  const p = read().proxies.find((x) => x.id === id);
  if (!p) throw new Error('No such proxy.');
  const started = Date.now();
  let check: ProxyCheck;
  try {
    const local = await ensureForwarder(p);
    const res = await fetch(IP_CHECK_URL(), { dispatcher: new ProxyAgent(local), signal: AbortSignal.timeout(15_000) } as RequestInit);
    if (!res.ok) throw new Error(`ipify answered ${res.status}`);
    const { ip } = (await res.json()) as { ip: string };
    check = { ok: true, ip, ms: Date.now() - started, error: null, at: Date.now() };
  } catch (err) {
    // The 15-second limit reads "The operation was aborted due to timeout" otherwise.
    const cause = err instanceof Error && err.name === 'TimeoutError' ? 'no answer in 15 seconds' : (err as { cause?: { message?: string } })?.cause?.message;
    check = { ok: false, ip: null, ms: null, error: (cause ?? (err instanceof Error ? err.message : String(err))).slice(0, 200), at: Date.now() };
  }
  const own = check.ok ? await ownIp() : null;
  const store = read();
  const entry = store.proxies.find((x) => x.id === id);
  if (entry) {
    const history = entry.history ?? [];
    const before = [...history].reverse().find((h) => h.ok && h.ip)?.ip ?? null;
    const wasOk = history.length ? history[history.length - 1].ok : true;
    const changed = Boolean(check.ok && check.ip && before && before !== check.ip);
    if (changed) entry.ipChange = { from: before!, to: check.ip!, at: check.at, acknowledged: false };
    entry.history = [...history, { ok: check.ok, ip: check.ip, at: check.at }].slice(-HISTORY);
    if (check.ok) entry.sameAsOwn = Boolean(own && check.ip === own);
    entry.check = check;
    write(store);
    // The accounts that go out through it hear about it (once when it goes down, not every check while it stays down).
    const users = Object.entries(store.assign)
      .filter(([, pid]) => pid === id)
      .map(([acc]) => acc);
    for (const acc of users) {
      if (!check.ok && wasOk)
        logEvent({ account: acc, kind: 'proxy-down', text: `Proxy "${entry.name}" is not working (${check.error}): jobs on this account wait` });
      if (changed) logEvent({ account: acc, kind: 'ip-change', text: `Proxy "${entry.name}" changed IP ${before} → ${check.ip}` });
    }
  }
  return check;
}

/** "OK, keep it": the IP change was seen. */
export function ackIpChange(id: string): void {
  const store = read();
  const p = store.proxies.find((x) => x.id === id);
  if (!p) throw new Error('No such proxy.');
  if (p.ipChange) p.ipChange.acknowledged = true;
  write(store);
}

const checking = new Set<string>();

/** Check a proxy in the background when its last check is old. Never throws, one check at a time per proxy. */
export function watchProxy(p: ProxyEntry): void {
  if (checking.has(p.id) || (p.check && Date.now() - p.check.at < RECHECK_MS)) return;
  checking.add(p.id);
  void testProxy(p.id)
    .catch(() => {})
    .finally(() => checking.delete(p.id));
}

let lastSweep = 0;

/** Every proxy given to an account, checked in the background when due (at most once a minute per process). */
export function watchAssigned(): void {
  if (Date.now() - lastSweep < 60_000) return;
  lastSweep = Date.now();
  try {
    const { proxies, assign } = read();
    const used = new Set(Object.values(assign));
    for (const p of proxies) if (used.has(p.id)) watchProxy(p);
  } catch {
    /* the store could not be read: the next sweep tries again */
  }
}

/** Where a proxy's IP is read. PROXY_IP_CHECK_URL replaces it (tests). */
const IP_CHECK_URL = () => process.env.PROXY_IP_CHECK_URL || 'https://api.ipify.org?format=json';

let own: { ip: string | null; at: number } | null = null;

/** This computer's own IP, read at most every 10 minutes. */
export async function ownIp(): Promise<string | null> {
  if (own && Date.now() - own.at < RECHECK_MS) return own.ip;
  own = { ip: await directIp(), at: Date.now() };
  return own.ip;
}

/** This computer's own IP, to show that a proxy really changes it. */
export async function directIp(): Promise<string | null> {
  try {
    const res = await fetch(IP_CHECK_URL(), { signal: AbortSignal.timeout(8000) });
    return ((await res.json()) as { ip: string }).ip;
  } catch {
    return null;
  }
}
