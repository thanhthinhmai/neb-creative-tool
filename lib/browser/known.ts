import { readFileSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { accountKey, chromeIsUp, MAX_ACCOUNTS, parseAccount, profileDir, type BrowserAccount, type BrowserService } from './chrome';

/**
 * Whether each account was signed in when last checked, kept next to the
 * browser profiles.
 *
 * Closing a service's Chrome keeps its login (it lives in the profile), and
 * the worker opens that Chrome again by itself when a job needs it. So "is the
 * window open" is the wrong question for whether a run can use the account —
 * it greyed ChatGPT out of the model picker the moment its browser was closed.
 * The answer is the last check's: written by every successful check on the
 * Accounts page, and on sign-out.
 *
 * Also kept here, for the status banner (GET /api/system): the credits the
 * service showed when last read, and what the service is waiting on from the
 * account holder (a notice to answer, no credits left) — written by the worker
 * when a job runs into it, cleared when the next job gets through.
 *
 * And which accounts a service has: each one ("flow", "flow-2"…) from the
 * moment it is added on the Accounts page (none on a fresh install).
 */

export interface Credits {
  /** Flow: the plan's monthly credits. */
  plan: number | null;
  /** Flow: the AI credits used once the plan's run out. */
  extra: number | null;
  /** Flow: what its account menu says about when the credits renew, when it says. */
  resets?: string | null;
  at: number;
}

export interface Blocked {
  message: string;
  at: number;
  /** Something only the person can answer in the window: it stays on the screen until then (needsYou.ts). */
  needsYou?: boolean;
}

interface Known {
  signedIn: boolean;
  email: string | null;
  checkedAt: number;
  credits?: Credits | null;
  blocked?: Blocked | null;
  /** The person opened the window (Accounts page): jobs leave it on the screen until then. */
  openUntil?: number;
  /** The first account taken off the list (added ones are deleted instead). */
  removed?: boolean;
  /**
   * Flow: the clip lengths its video settings offered, per model, at its last
   * video job ([] = no length choice, the model's one length). An Ultra plan
   * offers Veo 3.1 at 4/6/8s where the others make 8s only (seen 2026-11-16).
   */
  videoLengths?: Record<string, number[]>;
  /** Flow: "We noticed some unusual activity" refusals in a row (cleared by a job that gets through). */
  flags?: { count: number; at: number } | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'accounts.json');

type All = Partial<Record<BrowserAccount, Known>>;

/** The last list read whole: answered while the file cannot be read for a moment. */
let lastGood: All | null = null;
/** What the file looked like when lastGood was read: the same file is not opened and parsed again. */
let lastStamp = '';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The file, read whole. The Accounts page checks every account at once and the
 * worker writes too; a read that landed on a file half written came back
 * empty, and the next accounts ("flow-2"…) dropped off the page until the
 * next load. Now a file that does not parse is read again; still broken, the
 * last good list is used, and an update refuses rather than write the others
 * away. A file unchanged since the last read (size and time) is not opened:
 * every open file holds up a writer on Windows.
 */
async function readAll(forUpdate = false): Promise<All> {
  for (let attempt = 0; ; attempt++) {
    const st = await stat(file()).catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? null : undefined));
    if (st === null) return {};
    const stamp = st ? `${st.size}:${st.mtimeMs}` : '';
    if (stamp && stamp === lastStamp && lastGood) return structuredClone(lastGood);
    let text = '';
    try {
      text = await readFile(file(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    }
    try {
      lastGood = JSON.parse(text) as All;
      lastStamp = stamp;
      return structuredClone(lastGood);
    } catch {
      if (attempt < 4) {
        await pause(50 * (attempt + 1));
        continue;
      }
      if (forUpdate) throw new Error('accounts.json cannot be read; not written over.');
      return structuredClone(lastGood ?? {});
    }
  }
}

/**
 * Replace the file in one step (write a copy, rename it over). Windows refuses
 * the rename while any process has the file open — a reader somewhere always
 * may — so it is tried for a while, then the file is written in place (under
 * the lock; a reader that catches it half written reads again, above).
 */
async function writeAll(all: All): Promise<void> {
  await mkdir(path.dirname(file()), { recursive: true });
  const text = JSON.stringify(all, null, 2);
  const tmp = `${file()}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, text);
  let replaced = false;
  for (let attempt = 0; attempt < 25 && !replaced; attempt++) {
    try {
      await rename(tmp, file());
      replaced = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!(code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await unlink(tmp).catch(() => {});
        throw err;
      }
      await pause(10 + attempt * 10);
    }
  }
  if (!replaced) {
    await unlink(tmp).catch(() => {});
    await writeFile(file(), text);
  }
  lastGood = structuredClone(all);
  lastStamp = '';
}

/**
 * One change at a time across every process that writes the file (the app and
 * each worker): a lock file, taken with an exclusive create. Without it two
 * processes read the same list and the later write lost the other's change —
 * an account just added vanished again. A lock older than LOCK_STALE_MS was
 * left by a process that died, and is taken over.
 */
const LOCK_STALE_MS = 10_000;
async function withFileLock<T>(job: () => Promise<T>): Promise<T> {
  const lock = `${file()}.lock`;
  await mkdir(path.dirname(lock), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const h = await open(lock, 'wx');
      await h.writeFile(`${process.pid} ${Date.now()}`).finally(() => h.close());
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' && (err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
      const st = await stat(lock).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) await unlink(lock).catch(() => {});
      if (attempt > 600) throw new Error('accounts.json is locked by another process; not written.');
      await pause(10 + Math.min(attempt, 10) * 5);
    }
  }
  try {
    return await job();
  } finally {
    await unlink(lock).catch(() => {});
  }
}

/** Changes in this process one after another, each under the file lock. */
let writing: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = writing.then(
    () => withFileLock(job),
    () => withFileLock(job),
  );
  writing = next.catch(() => undefined);
  return next;
}

function update(account: BrowserAccount, change: (prev: Known | undefined) => Known): Promise<void> {
  return serial(async () => {
    const all = await readAll(true);
    all[account] = change(all[account]);
    await writeAll(all);
  });
}

/** Record what a check found. */
export async function rememberAccount(account: BrowserAccount, signedIn: boolean, email: string | null): Promise<void> {
  // Signed in but the name not read this time (the avatar was slow): the one read before stays.
  await update(account, (prev) => ({ ...prev, signedIn, email: signedIn ? (email ?? prev?.email ?? null) : email, checkedAt: Date.now() }));
}

export async function rememberCredits(account: BrowserAccount, credits: Omit<Credits, 'at'>): Promise<void> {
  await update(account, (prev) => ({
    signedIn: prev?.signedIn ?? true,
    email: prev?.email ?? null,
    checkedAt: prev?.checkedAt ?? Date.now(),
    ...prev,
    credits: { ...credits, at: Date.now() },
  }));
}

/** What the service waits on from the account holder; null clears it. */
export async function rememberBlocked(account: BrowserAccount, message: string | null): Promise<void> {
  if (!message && !(await readAll())[account]?.blocked) return;
  await update(account, (prev) => ({
    signedIn: prev?.signedIn ?? true,
    email: prev?.email ?? null,
    checkedAt: prev?.checkedAt ?? Date.now(),
    ...prev,
    blocked: message ? { message, at: Date.now() } : null,
  }));
}

/** A check in the window waits for the person; null: answered (another reason it is blocked for stays). */
export async function rememberNeedsYou(account: BrowserAccount, message: string | null): Promise<void> {
  if (!message && !(await readAll())[account]?.blocked?.needsYou) return;
  await update(account, (prev) => ({
    signedIn: prev?.signedIn ?? true,
    email: prev?.email ?? null,
    checkedAt: prev?.checkedAt ?? Date.now(),
    ...prev,
    blocked: message ? { message, at: Date.now(), needsYou: true } : null,
  }));
}

/** How long a window the person opened stays on the screen before a job may put it away. */
const OPENED_FOR_MS = 10 * 60_000;
export async function rememberOpened(account: BrowserAccount): Promise<void> {
  await update(account, (prev) => ({ signedIn: prev?.signedIn ?? false, email: prev?.email ?? null, checkedAt: prev?.checkedAt ?? 0, ...prev, openUntil: Date.now() + OPENED_FOR_MS }));
}

/** What a Flow account's video settings offered for a model (see Known.videoLengths). Written only when it changed. */
export async function rememberVideoLengths(account: BrowserAccount, model: string, lengths: number[]): Promise<void> {
  const prev = (await readAll())[account]?.videoLengths?.[model];
  if (prev && prev.join(',') === lengths.join(',')) return;
  await update(account, (p) => ({
    signedIn: p?.signedIn ?? true,
    email: p?.email ?? null,
    checkedAt: p?.checkedAt ?? Date.now(),
    ...p,
    videoLengths: { ...(p?.videoLengths ?? {}), [model]: lengths },
  }));
}

/** A flag older than this starts the count again. */
const FLAG_FORGET_MS = 6 * 60 * 60_000;

/** One more "unusual activity" refusal for this account: returns how many in a row (1 after a quiet spell). */
export async function rememberFlag(account: BrowserAccount): Promise<number> {
  let count = 1;
  await update(account, (p) => {
    const prev = p?.flags;
    count = prev && Date.now() - prev.at < FLAG_FORGET_MS ? prev.count + 1 : 1;
    return { signedIn: p?.signedIn ?? true, email: p?.email ?? null, checkedAt: p?.checkedAt ?? Date.now(), ...p, flags: { count, at: Date.now() } };
  });
  return count;
}

/** A job got through: the refusals in a row are forgotten. Written only when there were some. */
export async function clearFlags(account: BrowserAccount): Promise<void> {
  if (!(await readAll())[account]?.flags) return;
  await update(account, (p) => ({ signedIn: p?.signedIn ?? true, email: p?.email ?? null, checkedAt: p?.checkedAt ?? Date.now(), ...p, flags: null }));
}

/** Every account's record, read at once (for a plan made in sync code); the last good list when the file is mid-write. */
export function knownAllSync(): Partial<Record<BrowserAccount, Known>> {
  try {
    return JSON.parse(readFileSync(file(), 'utf8')) as Partial<Record<BrowserAccount, Known>>;
  } catch {
    return structuredClone(lastGood ?? {});
  }
}

export async function knownAccount(account: BrowserAccount): Promise<Known | null> {
  return (await readAll())[account] ?? null;
}

/** Signed in at the last check; null when it was never checked. */
export async function knownSignedIn(account: BrowserAccount): Promise<boolean | null> {
  return (await readAll())[account]?.signedIn ?? null;
}

/**
 * A service's accounts, the first one first: "flow" once it has a record
 * (added, or checked before) and is not removed, then every "flow-N" added.
 * A fresh install lists none: nothing shows that was never signed in.
 */
export async function accountsOf(service: BrowserService): Promise<BrowserAccount[]> {
  const all = await readAll();
  const first = all[service] && !all[service]?.removed ? [service] : [];
  const extra = (Object.keys(all) as BrowserAccount[])
    .map((k) => ({ k, p: parseAccount(k) }))
    .filter((x) => x.p?.service === service && x.p.slot > 1)
    .sort((a, b) => a.p!.slot - b.p!.slot)
    .map((x) => x.k);
  return [...first, ...extra];
}

/** Every account of every service, as known. */
export async function knownAccounts(service: BrowserService): Promise<{ account: BrowserAccount; known: Known | null }[]> {
  const all = await readAll();
  return (await accountsOf(service)).map((account) => ({ account, known: all[account] ?? null }));
}

/** Add an account to a service: the first slot when it was never added or was removed, else the next free one; not signed in yet. */
export async function addAccount(service: BrowserService): Promise<BrowserAccount> {
  const first = (await readAll())[service];
  if (!first || first.removed) {
    await update(service, () => ({ signedIn: false, email: null, checkedAt: Date.now() }));
    return service;
  }
  const taken = new Set((await accountsOf(service)).map((a) => parseAccount(a)!.slot));
  let slot = 2;
  while (taken.has(slot)) slot++;
  if (slot > MAX_ACCOUNTS) throw new Error(`At most ${MAX_ACCOUNTS} accounts per service.`);
  const account = accountKey(service, slot);
  await update(account, () => ({ signedIn: false, email: null, checkedAt: Date.now() }));
  return account;
}

/**
 * Take an account off the list. Its profile stays on disk (adding it again
 * finds the login). The first one ("flow") is kept as removed: the list leaves
 * it out and the next "Add account" takes that slot again.
 */
export async function removeAccount(account: BrowserAccount): Promise<void> {
  if (await chromeIsUp(account)) throw new Error('Close its browser first.');
  await serial(async () => {
    const all = await readAll(true);
    if ((parseAccount(account)?.slot ?? 1) <= 1) all[account] = { signedIn: false, email: null, checkedAt: Date.now(), removed: true };
    else delete all[account];
    await writeAll(all);
  });
}

/**
 * Can a run use this service now: any of its accounts signed in at the last
 * check (its browser may be closed — it is reopened for the job), or, never
 * checked, its browser is open.
 */
export async function accountUsable(service: BrowserService): Promise<{ usable: boolean; open: boolean; known: boolean | null }> {
  const accounts = await accountsOf(service);
  const each = await Promise.all(accounts.map(async (a) => ({ open: await chromeIsUp(a), known: await knownSignedIn(a) })));
  const known = each.some((e) => e.known === true) ? true : each.every((e) => e.known === null) ? null : false;
  const open = each.some((e) => e.open);
  return { usable: each.some((e) => e.known ?? e.open), open, known };
}
