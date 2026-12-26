import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { profilesRoot } from '../paths';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { pool } from '../db';

/**
 * A real Chrome per consumer-service account, signed in by the user, driven by us.
 *
 * Each account (Google Flow, …) gets its own profile directory, so its login
 * lives on between runs and never touches the user's everyday Chrome. Chrome
 * is started as an ordinary browser — not by the automation library — with a
 * local debugging port; the user signs in there by hand, and the worker
 * attaches to that same window over the port to do the work.
 *
 * Started this way because Google refuses to sign in inside a browser the
 * automation library launched ("This browser or app may not be secure"), and
 * because a person must do the signing in: no credentials are stored here.
 *
 * A service may have several accounts, each the user's own and signed in by
 * them (lib/browser/known.ts lists them): "flow" is the first, kept on the
 * profile and port it always had, "flow-2", "flow-3"… the next. Limits kept on
 * purpose: one job at a time per account, at the pace a person would work.
 * Nothing here solves CAPTCHAs or disguises the automation.
 */

export const BROWSER_SERVICES = {
  flow: { name: 'Google Flow', url: 'https://flow.google.com', port: 9341 },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com', port: 9342 },
  // Muse, Meta's AI agent (muse.ai — not the Meta AI app at meta.ai), on a Meta account.
  // Sign-in only for now: no job uses it yet. The key stays "meta" (profiles and ports are named by it).
  meta: { name: 'Muse', url: 'https://muse.ai', port: 9343 },
  // Grok Imagine in a Chrome window on the person's own Grok / X account (lib/browser/grok.ts).
  grok: { name: 'Grok', url: 'https://grok.com/imagine', port: 9344 },
} as const;
export type BrowserService = keyof typeof BROWSER_SERVICES;

/** One signed-in account of a service: "flow" (the first) or "flow-2", "flow-3"… */
export type BrowserAccount = BrowserService | `${BrowserService}-${number}`;

/** Accounts per service. Each is a Chrome window and a profile on disk. */
export const MAX_ACCOUNTS = 5;

export function accountKey(service: BrowserService, slot: number): BrowserAccount {
  return slot <= 1 ? service : `${service}-${slot}`;
}

/** The service and slot of an account key; null for anything else. */
export function parseAccount(key: string): { service: BrowserService; slot: number } | null {
  const m = /^([a-z]+)(?:-(\d+))?$/.exec(key);
  if (!m || !(m[1] in BROWSER_SERVICES)) return null;
  const slot = m[2] ? Number(m[2]) : 1;
  if (!(slot >= 1 && slot <= MAX_ACCOUNTS)) return null;
  return { service: m[1] as BrowserService, slot };
}

/** Name, home page and debugging port of an account: the next accounts of a service count up by 10 from its port. */
export function accountInfo(account: BrowserAccount): { service: BrowserService; slot: number; name: string; url: string; port: number } {
  const parsed = parseAccount(account);
  if (!parsed) throw new Error(`unknown browser account "${account}"`);
  const base = BROWSER_SERVICES[parsed.service];
  return {
    service: parsed.service,
    slot: parsed.slot,
    name: parsed.slot > 1 ? `${base.name} #${parsed.slot}` : base.name,
    url: base.url,
    port: base.port + (parsed.slot - 1) * 10,
  };
}

/**
 * Where Chrome is usually installed. On Windows a Chrome installed without
 * admin rights lives in the user's AppData (common on staff computers); on
 * macOS one can sit in ~/Applications.
 */
function chromeCandidates(): string[] {
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA, 'C:/Program Files'];
    return roots.filter((r): r is string => !!r).map((r) => path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  if (process.platform === 'darwin') {
    const app = path.join('Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
    return [path.join('/Applications', app), path.join(os.homedir(), 'Applications', app)];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
}

/** The installed Chrome, or null. CHROME_PATH wins. */
export function findChrome(): string | null {
  const set = process.env.CHROME_PATH?.trim();
  if (set) return set;
  return chromeCandidates().find((p) => existsSync(p)) ?? null;
}

/**
 * The Chrome the app drives (Flow) and renders with (static ads). When none is
 * found this is the usual path, so the error names where Chrome was expected.
 */
export const CHROME = findChrome() ?? chromeCandidates()[0];

export function profileDir(account: BrowserAccount): string {
  return path.join(profilesRoot(), account);
}

export const debugUrl = (account: BrowserAccount) => `http://127.0.0.1:${accountInfo(account).port}`;

/** The id of the Chrome answering on the account's port (it changes at every start); null when none answers. */
async function browserOnPort(account: BrowserAccount): Promise<string | null> {
  try {
    const res = await fetch(`${debugUrl(account)}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl?: string };
    return webSocketDebuggerUrl?.split('/').pop() || '?';
  } catch {
    return null;
  }
}

/** Which Chrome this profile was last started as (browserOnPort), written once its port answers. */
const browserMarker = (account: BrowserAccount) => path.join(profileDir(account), 'launched-browser.txt');

/**
 * Is the Chrome on this port the one started on this account's profile? Ports are
 * fixed per account, so another copy of the app (a second data folder: a test copy,
 * the dev server) finds the other copy's Chrome there, signed in to that copy's
 * Google account; it must not check, use or sign out that window. Started by this
 * code: the id it wrote at start must match. Started before the id was kept: ours
 * when the profile has been used by Chrome at all.
 */
function ownsBrowser(account: BrowserAccount, id: string): boolean {
  try {
    return readFileSync(browserMarker(account), 'utf8').trim() === id;
  } catch {
    return existsSync(path.join(profileDir(account), 'Local State'));
  }
}

/** Is this account's Chrome (on its own profile) running with its debugging port open? */
export async function chromeIsUp(account: BrowserAccount): Promise<boolean> {
  const id = await browserOnPort(account);
  return id !== null && ownsBrowser(account, id);
}

/** The proxy the account's Chrome was started with ('' none; null: started before proxies were kept). */
const proxyMarker = (account: BrowserAccount) => path.join(profileDir(account), 'launched-proxy.txt');

function launchedProxy(account: BrowserAccount): string | null {
  try {
    return readFileSync(proxyMarker(account), 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * The local proxy the account should go out through ('' for none). Throws
 * ProxyDown when it has one that cannot be started: Chrome is then not opened
 * without it.
 */
async function wantedProxy(account: BrowserAccount): Promise<string> {
  // Imported when needed: lib/proxy reads profileDir from this module.
  const { proxyUrlFor } = await import('../proxy/proxy');
  return (await proxyUrlFor(`browser:${account}`)) ?? '';
}

/**
 * Keep WebRTC from showing the real IP behind a proxy. The command-line flag
 * (--force-webrtc-ip-handling-policy) is ignored by current Chrome — a page
 * still read this computer's IP through a STUN server — but the same policy
 * in the profile's preferences holds (checked: no ICE candidate at all). Set
 * before Chrome starts, merged into the preferences it already has; Chrome
 * keeps it when it rewrites the file.
 */
export function blockWebRtcLeak(dir: string): void {
  const file = path.join(dir, 'Default', 'Preferences');
  let prefs: Record<string, unknown> = {};
  try {
    prefs = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    /* a new profile: start from nothing */
  }
  const webrtc = (prefs.webrtc ?? {}) as Record<string, unknown>;
  if (webrtc.ip_handling_policy === 'disable_non_proxied_udp' && webrtc.multiple_routes_enabled === false && webrtc.nonproxied_udp_enabled === false) return;
  prefs.webrtc = { ...webrtc, ip_handling_policy: 'disable_non_proxied_udp', multiple_routes_enabled: false, nonproxied_udp_enabled: false };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(prefs));
}

/** Close the account's Chrome now (the login stays in the profile) and wait until it is gone. */
export async function closeChromeNow(account: BrowserAccount): Promise<void> {
  if (!(await chromeIsUp(account))) return;
  const browser = await chromium.connectOverCDP(debugUrl(account));
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.close').catch(() => {});
  for (const until = Date.now() + 10_000; Date.now() < until && (await chromeIsUp(account));) await new Promise((r) => setTimeout(r, 250));
}

/**
 * Start this account's Chrome (an ordinary window) on its profile, if it is not
 * running — through the account's proxy when it has one, with WebRTC kept to
 * the proxy too, so the real IP does not show. A Chrome already running on
 * another proxy (or none) is restarted when `restart` (the caller holds the
 * account: no job of this or another process is in the window); otherwise it
 * is used as it is and a warning logged.
 */
/**
 * `minimized`: the window is made off the screen (OFFSCREEN), only its taskbar button shows —
 * every window opened for a job, Flow, ChatGPT and Grok alike (the owner's call, 2026-11-18:
 * nothing may come over the work they are doing). Jobs work in background tabs, which run
 * the same there (the throttling flags below; checked with loads, clicks and screenshots).
 * The sign-in window (connectAccount) opens in front.
 */
export async function openChrome(account: BrowserAccount, url: string = accountInfo(account).url, opts?: { restart?: boolean; minimized?: boolean }): Promise<void> {
  const want = await wantedProxy(account);
  if (await chromeIsUp(account)) {
    const had = launchedProxy(account) ?? '';
    if (had === want) return;
    if (!opts?.restart) {
      console.warn(
        `[chrome] ${accountInfo(account).name} runs ${had ? 'through another proxy' : 'without its proxy'}; it is restarted through ${want ? 'the new proxy' : 'no proxy'} at its next job.`,
      );
      return;
    }
    console.warn(`[chrome] ${accountInfo(account).name}: restarting Chrome to go out through ${want ? 'its proxy' : 'no proxy'}.`);
    await closeChromeNow(account);
  }
  if (await browserOnPort(account)) {
    // Just started by this app's other process (Next or the worker): its id is written a moment later.
    for (const until = Date.now() + 3000; Date.now() < until; ) {
      await new Promise((r) => setTimeout(r, 300));
      if (await chromeIsUp(account)) return;
    }
    throw new Error(
      `Port ${accountInfo(account).port} for ${accountInfo(account).name} is taken by a Chrome on another profile (another copy of the app?). Close that copy's browser first.`,
    );
  }
  const dir = profileDir(account);
  mkdirSync(dir, { recursive: true });
  if (want) blockWebRtcLeak(dir);
  const child = spawn(
    CHROME,
    [
      `--user-data-dir=${dir}`,
      `--remote-debugging-port=${accountInfo(account).port}`,
      '--no-first-run',
      '--no-default-browser-check',
      // Jobs run in background tabs, often with the window behind others: not slowed down for it.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      // Made off the screen from the start: no flash over the person's work, and never a
      // minimized window to restore (restoring one can take the keyboard focus).
      ...(opts?.minimized ? [`--window-position=${OFFSCREEN.left},${OFFSCREEN.top}`, `--window-size=${OFFSCREEN.width},${OFFSCREEN.height}`] : []),
      ...(want ? [`--proxy-server=${want}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] : []),
      url,
    ],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  writeFileSync(proxyMarker(account), want);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const id = await browserOnPort(account);
    if (id) {
      writeFileSync(browserMarker(account), id);
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Chrome for ${accountInfo(account).name} did not open its debugging port.`);
}

/**
 * Close the tabs whose page no longer answers. Playwright attaches to every
 * tab when it connects, and one frozen tab (a second flow.google.com tab whose
 * script hung) made every connect time out — two video jobs failed on it
 * while Chrome itself and the project tab were fine. Raw CDP, one tab at a
 * time; returns how many it closed.
 */
export async function closeHungTabs(account: BrowserAccount): Promise<number> {
  const version = (await (await fetch(`${debugUrl(account)}/json/version`, { signal: AbortSignal.timeout(3000) })).json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('CDP socket failed'));
  });
  let id = 0;
  const send = (method: string, params: object = {}, sessionId?: string, ms = 4000) =>
    new Promise<{ result?: Record<string, unknown>; error?: unknown } | null>((resolve) => {
      const n = ++id;
      const timer = setTimeout(() => resolve(null), ms);
      const onMessage = (e: MessageEvent) => {
        const d = JSON.parse(String(e.data));
        if (d.id !== n) return;
        clearTimeout(timer);
        ws.removeEventListener('message', onMessage);
        resolve(d);
      };
      ws.addEventListener('message', onMessage);
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  let closed = 0;
  try {
    const targets = ((await send('Target.getTargets'))?.result?.targetInfos ?? []) as { targetId: string; type: string; url: string }[];
    for (const t of targets.filter((x) => x.type === 'page')) {
      const attached = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      const sessionId = attached?.result?.sessionId as string | undefined;
      const alive = sessionId ? await send('Runtime.evaluate', { expression: '1' }, sessionId) : null;
      if (sessionId) await send('Target.detachFromTarget', { sessionId }, undefined, 2000);
      if (alive) continue;
      await send('Target.closeTarget', { targetId: t.targetId });
      console.warn(`[chrome] ${accountInfo(account).name}: closed a tab that stopped answering (${t.url.slice(0, 80)})`);
      closed++;
    }
  } finally {
    ws.close();
  }
  return closed;
}

/**
 * Where a job's Chrome window is kept: open but off the screen. A minimized window comes
 * back over the person's work when its taskbar button is clicked (Windows always restores
 * it); one placed out here still shows on the taskbar, and a click "opens" it where
 * nothing is visible (the owner's call, 2026-11-18). Not headless: Google rates a
 * headless browser as a bot, and Flow flags accounts for less.
 */
export const OFFSCREEN = { left: -25000, top: -25000, width: 1280, height: 900 };

/**
 * Every window of this Chrome off the screen (hide) or back in the middle of it (show).
 * `reveal`: only the windows kept off the screen come back (a window the person placed or
 * minimized on the screen is left where it is) — an account that is not signed in.
 * Returns how many windows moved.
 */
export async function placeWindows(browser: Browser, where: 'hide' | 'show' | 'reveal'): Promise<number> {
  const cdp = await browser.newBrowserCDPSession();
  let moved = 0;
  try {
    const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; type: string }[] };
    const windows = new Set<number>();
    for (const t of targetInfos.filter((x) => x.type === 'page')) {
      const w = (await cdp.send('Browser.getWindowForTarget', { targetId: t.targetId }).catch(() => null)) as { windowId: number } | null;
      if (w) windows.add(w.windowId);
    }
    for (const windowId of windows) {
      const { bounds } = (await cdp.send('Browser.getWindowBounds', { windowId })) as { bounds: { left: number; top: number; windowState: string } };
      if (where === 'hide' && bounds.windowState === 'normal' && bounds.left === OFFSCREEN.left && bounds.top === OFFSCREEN.top) continue;
      // Hiding never restores a minimized (or maximized / fullscreen) window: restoring can take
      // the keyboard focus from what the person is doing. Only a window shown on the screen moves.
      if (where === 'hide' && bounds.windowState !== 'normal') continue;
      if (where === 'reveal' && !(bounds.left === OFFSCREEN.left && bounds.top === OFFSCREEN.top)) continue;
      // Position and size only apply to a "normal" window.
      if (bounds.windowState !== 'normal') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: where === 'hide' ? OFFSCREEN : { left: 80, top: 40, width: 1280, height: 900 } });
      moved++;
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
  return moved;
}

/**
 * May this account's windows be kept off the screen? Only when it is signed in by its last
 * check: a window that still needs a sign-in must stay where the person can see and
 * click it (the owner's call, 2026-11-21). Never checked counts as not signed in. Nor
 * while a check waits for the person (needsYou.ts), or just after they opened it.
 */
async function hideable(account: BrowserAccount): Promise<boolean> {
  const { knownAccount } = await import('./known'); // known.ts imports this file
  const known = await knownAccount(account).catch(() => null);
  return known?.signedIn === true && !known.blocked?.needsYou && (known.openUntil ?? 0) < Date.now();
}

/**
 * Bring this account's windows back on the screen when it turns out not to be signed in
 * (a job or a check found it signed out): the person has to sign in there. Never throws.
 */
export async function revealWindows(account: BrowserAccount): Promise<void> {
  if (!(await chromeIsUp(account).catch(() => false))) return;
  const browser = await chromium.connectOverCDP(debugUrl(account), { timeout: 10_000 }).catch(() => null);
  if (!browser) return;
  const moved = await placeWindows(browser, 'reveal').catch(() => 0);
  await browser.close().catch(() => {});
  // Back on the screen is not enough: it would sit behind what the person is doing.
  if (moved) await (await import('./needsYou')).raiseWindow(account);
}

/**
 * Attach to this account's Chrome (starting it if needed); its windows are kept off the
 * screen (placeWindows) when the account is signed in, unless `show` (the sign-in window,
 * connectAccount). Not signed in, a window kept off the screen comes back on it.
 * Close with `browser.close()` only detaches.
 */
export async function attach(account: BrowserAccount, opts?: { show?: boolean }): Promise<{ browser: Browser; context: BrowserContext }> {
  const hide = !opts?.show && (await hideable(account));
  // Inside exclusive() the window is ours: a Chrome on the wrong proxy is restarted.
  await openChrome(account, undefined, { restart: holding.has(account), minimized: hide });
  const browser = await chromium.connectOverCDP(debugUrl(account), { timeout: 30_000 }).catch(async (err) => {
    // A frozen tab blocks the connect: close it and try once more.
    if (!/Timeout/i.test(String(err)) || !(await closeHungTabs(account).catch(() => 0))) throw err;
    return chromium.connectOverCDP(debugUrl(account), { timeout: 30_000 });
  });
  const context = browser.contexts()[0];
  if (!context) throw new Error(`Chrome for ${accountInfo(account).name} has no window open.`);
  if (hide) await placeWindows(browser, 'hide').catch(() => {});
  else if (!opts?.show) await placeWindows(browser, 'reveal').catch(() => {});
  return { browser, context };
}

/**
 * A new tab opened behind the others, for a job or a check. A plain new tab
 * becomes the shown tab and Windows brings its Chrome window to the front:
 * every Grok clip, Flow clip and ChatGPT image (and opening the Accounts page)
 * popped a window over whatever the person was doing. The page is driven the
 * same in the background (tested 2026-11-16 on Grok: load, clicks, menus and a
 * screenshot; Chrome paints it slower, the waits cover that). Falls back to a
 * plain tab when Chrome refuses.
 */
export async function backgroundTab(browser: Browser, context: BrowserContext): Promise<Page> {
  try {
    const cdp = await browser.newBrowserCDPSession();
    const opened = context.waitForEvent('page', { timeout: 5000 });
    await cdp.send('Target.createTarget', { url: 'about:blank', background: true });
    const page = await opened;
    await cdp.detach().catch(() => {});
    return page;
  } catch {
    return context.newPage();
  }
}

/**
 * One job at a time per account, in this process: a person works one prompt
 * at a time in one window, and two jobs typing into the same page would mix.
 */
const queues = new Map<BrowserAccount, Promise<unknown>>();
/** Jobs queued or running per account in this process, so a caller can pick a free account. */
const active = new Map<BrowserAccount, number>();
/** Accounts whose window a job of this process holds right now (both locks taken). */
const holding = new Set<BrowserAccount>();

/** Is a job of this process queued or running on this account? */
export function busyHere(account: BrowserAccount): boolean {
  return (active.get(account) ?? 0) > 0;
}

/** Thrown when another process holds the account's window longer than the caller will wait. */
export class BrowserBusy extends Error {
  constructor(account: BrowserAccount) {
    super(`${accountInfo(account).name}: the browser is busy with another job.`);
  }
}

/**
 * The same rule across processes. The queue above only orders jobs inside one
 * process, and two workers (one in the user's terminal, one started elsewhere)
 * ran at once and typed into the same ChatGPT and Flow windows. A Postgres
 * advisory lock per account, held on its own connection for the length of the
 * job: released when the job ends, and by the server if the process dies.
 */
const LOCK_CLASS = 4242;
function lockId(account: BrowserAccount): number {
  const { service, slot } = accountInfo(account);
  const n = Object.keys(BROWSER_SERVICES).indexOf(service) + 1;
  // The first account keeps the id it always had.
  return slot === 1 ? n : n * 100 + slot;
}

async function crossProcessLock(account: BrowserAccount, waitMs: number): Promise<() => Promise<void>> {
  const id = lockId(account);
  const client = await pool.connect();
  try {
    for (const until = Date.now() + waitMs; ;) {
      const { rows } = await client.query<{ ok: boolean }>('select pg_try_advisory_lock($1, $2) as ok', [LOCK_CLASS, id]);
      if (rows[0]?.ok) break;
      if (Date.now() >= until) throw new BrowserBusy(account);
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (err) {
    client.release();
    throw err;
  }
  return async () => {
    await client.query('select pg_advisory_unlock($1, $2)', [LOCK_CLASS, id]).catch(() => {});
    client.release();
  };
}

/**
 * Up to `slots` jobs at once on one account, across processes — for services
 * driven by their own calls from one shared tab (Flow, lib/browser/flowApi.ts:
 * up to 5 per account, owner's choice 2026-11-17, as G-Labs Studio does). Each
 * slot is a Postgres advisory lock (class 4243). They are all held on one
 * connection per process kept for the purpose: a pool connection per running
 * job would take the pool's 10 (a clip runs for minutes). A session lock is
 * re-entrant, so the slots this process holds are tracked here too.
 */
const SLOT_CLASS = 4243;
let slotClient: Promise<import('pg').PoolClient> | null = null;
const slotsHeld = new Set<number>();
const slotJobs = new Map<BrowserAccount, number>();
// One query at a time on the shared connection: pg warns (and pg@9 refuses) when a
// client gets a query while another is running — seen with 5 clips starting at once.
let slotQueue: Promise<unknown> = Promise.resolve();
function slotQuery<R>(client: import('pg').PoolClient, sql: string, args: unknown[]): Promise<R[]> {
  const run = slotQueue.then(() => client.query(sql, args)).then((r) => r.rows as R[]);
  slotQueue = run.catch(() => undefined);
  return run;
}

/** Jobs of this process holding (or waiting for) a slot on this account. */
export function slotsHere(account: BrowserAccount): number {
  return slotJobs.get(account) ?? 0;
}

export async function shared<T>(account: BrowserAccount, slots: number, job: () => Promise<T>, opts?: { waitMs?: number }): Promise<T> {
  slotJobs.set(account, slotsHere(account) + 1);
  try {
    slotClient ??= pool.connect();
    const client = await slotClient;
    const base = lockId(account) * 10;
    let key = -1;
    for (const until = Date.now() + (opts?.waitMs ?? 60 * 60_000); key < 0; ) {
      for (let k = 0; k < slots && key < 0; k++) {
        if (slotsHeld.has(base + k)) continue;
        slotsHeld.add(base + k);
        const rows = await slotQuery<{ ok: boolean }>(client, 'select pg_try_advisory_lock($1, $2) as ok', [SLOT_CLASS, base + k]).catch(() => [{ ok: false }]);
        if (rows[0]?.ok) key = base + k;
        else slotsHeld.delete(base + k);
      }
      if (key >= 0) break;
      if (Date.now() >= until) throw new BrowserBusy(account);
      await new Promise((r) => setTimeout(r, 1000));
    }
    try {
      return await job();
    } finally {
      await slotQuery(client, 'select pg_advisory_unlock($1, $2)', [SLOT_CLASS, key]).catch(() => {});
      slotsHeld.delete(key);
    }
  } finally {
    slotJobs.set(account, slotsHere(account) - 1);
    // Nothing held or waiting: give the connection back (a script's pool.end() waits for it).
    if (!slotsHeld.size && [...slotJobs.values()].every((n) => n <= 0) && slotClient) {
      const c = slotClient;
      slotClient = null;
      await c.then((x) => x.release()).catch(() => {});
    }
  }
}

export function exclusive<T>(account: BrowserAccount, job: () => Promise<T>, opts?: { waitMs?: number }): Promise<T> {
  active.set(account, (active.get(account) ?? 0) + 1);
  const prev = queues.get(account) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      // A worker waits for the other process's job (minutes); the Accounts
      // page's check gives up after a few seconds instead of hanging.
      const release = await crossProcessLock(account, opts?.waitMs ?? 60 * 60_000);
      holding.add(account);
      try {
        return await job();
      } finally {
        holding.delete(account);
        await release();
      }
    })
    .finally(() => active.set(account, (active.get(account) ?? 1) - 1));
  queues.set(
    account,
    next.catch(() => undefined),
  );
  return next;
}
