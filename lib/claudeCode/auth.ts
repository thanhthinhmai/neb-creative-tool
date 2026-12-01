import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { resourcesDir } from '../paths';
import { clearNeedsLogin, forget } from '../accounts/health';
import { profileDir } from '../browser/chrome';
import { captureBrowser, openSigninWindow } from '../browser/signin';
import { assignProxy, proxyEnvFor, proxyOf } from '../proxy/proxy';

/**
 * Claude · plan: sign in to Claude (Pro/Max) for this app, with Claude Code's
 * own `claude auth login` — the Claude Code that ships inside the Agent SDK.
 *
 * Each sign-in is kept in a Claude Code config folder of the app's own, next
 * to the browser profiles (CLAUDE_CONFIG_DIR), not in ~/.claude: signing out
 * here does not sign Claude Code in VS Code out, and the two may be different
 * accounts. Requests then go through Claude Code with that folder
 * (lib/claudeCode/structured.ts); the app never reads the tokens itself.
 *
 * Several accounts ("slots" 1–5): slot 1 is the folder "claude-code" (the one
 * the app always had), the next ones "claude-code-2"… A slot exists while its
 * folder does — slot 1 too, so a fresh install lists no Claude account.
 * Calls rotate over the signed-in ones (structured.ts).
 *
 * Each slot is the account "claude:<slot>" of lib/accounts/health.ts (resting,
 * needs sign-in, off) and can have a proxy (lib/proxy): every Claude Code
 * process of that slot — status, sign-in, usage, calls — runs with the
 * proxy's HTTPS_PROXY, and does not run at all while the proxy is down.
 */

/** The health / proxy id of a slot. */
export const claudeId = (slot: number) => `claude:${slot}`;

export const MAX_CLAUDE_ACCOUNTS = 5;

const root = () => path.dirname(profileDir('chatgpt'));

export const claudeConfigDir = (slot = 1) => path.join(root(), slot <= 1 ? 'claude-code' : `claude-code-${slot}`);

/** The slots: 1 while its "claude-code" folder exists, then every "claude-code-N" folder. */
export function claudeSlots(): number[] {
  let extra: number[] = [];
  try {
    extra = readdirSync(root())
      .map((d) => /^claude-code-(\d+)$/.exec(d)?.[1])
      .map(Number)
      .filter((n) => n >= 2 && n <= MAX_CLAUDE_ACCOUNTS && existsSync(claudeConfigDir(n)));
  } catch {
    // No folder yet.
  }
  return [...(existsSync(claudeConfigDir(1)) ? [1] : []), ...extra.sort((a, b) => a - b)];
}

/** The Claude Code binary the Agent SDK installed for this platform. */
export function claudeExe(): string {
  return path.join(
    resourcesDir(),
    'node_modules',
    '@anthropic-ai',
    `claude-agent-sdk-${process.platform}-${process.arch}`,
    process.platform === 'win32' ? 'claude.exe' : 'claude',
  );
}

/**
 * The environment Claude Code runs with: that slot's sign-in, never the API
 * key, and the slot's proxy when it has one. Throws ProxyDown (lib/proxy)
 * when the proxy cannot be reached — Claude Code is then not run at all,
 * rather than run from this computer's own IP.
 */
export async function claudeEnv(slot = 1): Promise<NodeJS.ProcessEnv & Record<string, string>> {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: claudeConfigDir(slot) } as NodeJS.ProcessEnv & Record<string, string>;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  // A proxy set for the whole app must not leak into a slot without one.
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete env[k];
  return { ...env, ...(await proxyEnvFor(claudeId(slot))) };
}

async function claude(slot: number, args: string[], timeoutMs = 20_000): Promise<{ code: number | null; out: string }> {
  mkdirSync(claudeConfigDir(slot), { recursive: true });
  const env = await claudeEnv(slot);
  return new Promise((resolve, reject) => {
    const c = spawn(claudeExe(), args, { env, windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => c.kill(), timeoutMs);
    c.on('error', (err) => {
      clearTimeout(t);
      reject(err);
    });
    c.on('exit', (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
  });
}

export interface ClaudeStatus {
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  login: 'idle' | 'waiting';
}

type SlotStatus = Omit<ClaudeStatus, 'login'> & {
  /** The slot's proxy is down: its status could not be read (the last known one is shown). */
  proxyError?: string | null;
};

const cached = new Map<number, { at: number; status: SlotStatus }>();

async function slotStatus(slot: number, fresh: boolean): Promise<SlotStatus> {
  const c = cached.get(slot);
  if (!fresh && c && Date.now() - c.at <= 60_000) return c.status;
  let status: SlotStatus = { signedIn: false, email: null, plan: null };
  try {
    const { out } = await claude(slot, ['auth', 'status', '--json']);
    const j = JSON.parse(out.slice(out.indexOf('{'))) as { loggedIn?: boolean; email?: string; subscriptionType?: string };
    status = { signedIn: Boolean(j.loggedIn), email: j.email ?? null, plan: j.subscriptionType ?? null };
  } catch (err) {
    // The proxy is down: keep what was known, say why it is not fresh.
    if (err instanceof Error && err.name === 'ProxyDown') status = { ...(c?.status ?? status), proxyError: err.message };
    // Otherwise not installed or not signed in: reported as signed out.
  }
  cached.set(slot, { at: Date.now(), status });
  return status;
}

/** Forget a slot's cached status (after an auth error, a sign-in or a sign-out). */
export function forgetClaudeStatus(slot: number): void {
  cached.delete(slot);
}

/**
 * One slot's sign-in; without a slot, the plan as a whole — signed in when any
 * account is (the first signed-in one's email and plan).
 */
export async function claudeStatus(fresh = false, slot?: number): Promise<ClaudeStatus> {
  const login = pending ? 'waiting' : 'idle';
  if (slot) return { ...(await slotStatus(slot, fresh)), login };
  const all = await Promise.all(claudeSlots().map((s) => slotStatus(s, fresh)));
  const first = all.find((s) => s.signedIn);
  return { ...(first ?? { signedIn: false, email: null, plan: null }), login };
}

export interface ClaudeAccount extends SlotStatus {
  slot: number;
  /** Signed in to the same Claude account as this earlier slot: shares its limits, adds nothing. */
  sameAs: number | null;
}

/** Every Claude account of the app, slot order, with duplicates flagged. */
export async function claudeAccounts(fresh = false): Promise<ClaudeAccount[]> {
  const slots = claudeSlots();
  const all = await Promise.all(slots.map((s) => slotStatus(s, fresh)));
  return slots.map((slot, i) => {
    const s = all[i];
    const dup = s.signedIn && s.email ? slots.find((_, j) => j < i && all[j].signedIn && all[j].email === s.email) : undefined;
    return { slot, ...s, sameAs: dup ?? null };
  });
}

/** Sign a slot out; its health record and proxy go with the sign-in. */
export async function claudeSignOut(slot = 1): Promise<void> {
  if (pending?.slot === slot) closePending();
  await claude(slot, ['auth', 'logout']);
  forgetClaudeStatus(slot);
  forget(claudeId(slot));
  assignProxy(claudeId(slot), null);
}

/** The slot "+ Add another Claude account" would make, without making it (its proxy is picked first); null when full. */
export function nextClaudeSlot(): number | null {
  const taken = new Set(claudeSlots());
  for (let s = 1; s <= MAX_CLAUDE_ACCOUNTS; s++) if (!taken.has(s)) return s;
  return null;
}

/** Make the next free slot (its folder), to sign in to another account. */
export function addClaudeSlot(): number {
  const s = nextClaudeSlot();
  if (!s) throw new Error(`At most ${MAX_CLAUDE_ACCOUNTS} Claude accounts.`);
  mkdirSync(claudeConfigDir(s), { recursive: true });
  return s;
}

/** Sign a slot out and delete its folder — the first one too ("Add account" makes it again). */
export async function removeClaudeSlot(slot: number): Promise<void> {
  await claudeSignOut(slot).catch(() => {});
  await rm(claudeConfigDir(slot), { recursive: true, force: true });
  await rm(path.join(root(), slot <= 1 ? 'claude-plan-usage.json' : `claude-plan-usage-${slot}.json`), { force: true });
  forgetClaudeStatus(slot);
  forget(claudeId(slot));
  assignProxy(claudeId(slot), null);
}

// ── Sign in ───────────────────────────────────────────────────────────────

let pending: { slot: number; child: ChildProcessWithoutNullStreams; timer: NodeJS.Timeout } | null = null;

/** The slot a sign-in is waiting for, if any. */
export function claudeLoginSlot(): number | null {
  return pending?.slot ?? null;
}

function closePending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.child.kill();
  pending = null;
}

export interface ClaudeLogin {
  url: string;
  slot: number;
  /** Opened here in a window going through the slot's proxy (the page must not open it again). */
  opened: boolean;
  proxyName: string | null;
}

/**
 * Start `claude auth login` for a slot. It finishes on its own when the
 * browser comes back to it on this computer; the URL it prints is the
 * fallback, whose page shows a code to paste (submitClaudeCode). One sign-in
 * at a time; it gives up after ten minutes.
 *
 * Without a proxy Claude Code opens the person's own browser itself. With
 * one, Claude Code is handed a stand-in browser (BROWSER) that only notes the
 * link, and the link is opened in a window going through the slot's proxy
 * (lib/browser/signin.ts) — the sign-in comes from the same IP as the
 * account's calls, and still finishes by itself (Chrome does not proxy
 * localhost).
 */
export async function startClaudeLogin(slot = 1): Promise<ClaudeLogin> {
  closePending();
  mkdirSync(claudeConfigDir(slot), { recursive: true });
  // Through the slot's proxy: the code is exchanged for tokens from here.
  const env = await claudeEnv(slot);
  const proxied = Boolean(proxyOf(claudeId(slot)));
  const capture = proxied ? captureBrowser(claudeId(slot)) : null;
  if (capture) {
    rmSync(capture.file, { force: true });
    env.BROWSER = capture.program;
  }
  const child = spawn(claudeExe(), ['auth', 'login', '--claudeai'], { env, windowsHide: true });
  pending = { slot, child, timer: setTimeout(closePending, 10 * 60_000) };
  child.on('exit', (code) => {
    if (pending?.child === child) {
      clearTimeout(pending.timer);
      pending = null;
    }
    forgetClaudeStatus(slot);
    // Signed in again: back in line.
    if (code === 0) clearNeedsLogin(claudeId(slot));
  });

  const printed = await new Promise<string>((resolve, reject) => {
    let out = '';
    const give = setTimeout(() => reject(new Error('Claude Code did not start the sign-in.')), 30_000);
    const read = (d: Buffer) => {
      out += d;
      const url = /https:\/\/\S+\/oauth\/authorize\?\S+/.exec(out)?.[0];
      if (url) {
        clearTimeout(give);
        resolve(url);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (err) => {
      clearTimeout(give);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(give);
      reject(new Error(`Claude Code sign-in ended (${code}): ${out.trim().slice(-200)}`));
    });
  });
  if (!capture) return { url: printed, slot, opened: false, proxyName: null };

  // The link Claude Code meant to open (it comes back to this computer and finishes by itself);
  // the printed one (paste a code) when it never asked for a browser.
  let link = printed;
  for (let i = 0; i < 40; i++) {
    try {
      const got = readFileSync(capture.file, 'utf8').trim().replace(/^"|"$/g, '');
      if (/^https:\/\//.test(got)) {
        link = got;
        break;
      }
    } catch {
      /* not written yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  rmSync(capture.file, { force: true });
  try {
    const w = await openSigninWindow(claudeId(slot), link);
    return { url: link, slot, opened: w.opened, proxyName: w.proxyName };
  } catch (err) {
    // The proxy went down: no sign-in from this computer's own IP.
    closePending();
    throw err;
  }
}

/** The code the fallback page shows, passed to the waiting `claude auth login`. */
export function submitClaudeCode(code: string): void {
  if (!pending) throw new Error('No sign-in is waiting. Press Sign in again.');
  pending.child.stdin.write(`${code.trim()}\n`);
}
