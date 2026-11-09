import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
 * And which accounts a service has: the first ("flow") always, the next ones
 * ("flow-2"…) from the moment they are added on the Accounts page.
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
}

interface Known {
  signedIn: boolean;
  email: string | null;
  checkedAt: number;
  credits?: Credits | null;
  blocked?: Blocked | null;
  /** The first account taken off the list (added ones are deleted instead). */
  removed?: boolean;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'accounts.json');

type All = Partial<Record<BrowserAccount, Known>>;

/** The last list read whole: answered while the file cannot be read for a moment. */
let lastGood: All | null = null;

/**
 * The file, read whole. The Accounts page checks every account at once and the
 * worker writes too; a read that landed on a file half written came back
 * empty, and the next accounts ("flow-2"…) dropped off the page until the
 * next load. Now a write replaces the file in one step (rename), and a file
 * that does not parse is read again; still broken, the last good list is
 * used, and an update refuses rather than write the others away.
 */
async function readAll(forUpdate = false): Promise<All> {
  for (let attempt = 0; ; attempt++) {
    let text: string;
    try {
      text = await readFile(file(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      text = '';
    }
    try {
      return (lastGood = JSON.parse(text) as All);
    } catch {
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        continue;
      }
      if (forUpdate) throw new Error('accounts.json cannot be read; not written over.');
      return lastGood ?? {};
    }
  }
}

async function writeAll(all: All): Promise<void> {
  await mkdir(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(all, null, 2));
  // Windows refuses the rename for a moment while another process has the file open.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file());
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 9 || !(code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await unlink(tmp).catch(() => {});
        throw err;
      }
      await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
    }
  }
  lastGood = all;
}

/** Changes in this process one after another: two at once read the same list and the later write lost the earlier change. */
let writing: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = writing.then(job, job);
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

export async function knownAccount(account: BrowserAccount): Promise<Known | null> {
  return (await readAll())[account] ?? null;
}

/** Signed in at the last check; null when it was never checked. */
export async function knownSignedIn(account: BrowserAccount): Promise<boolean | null> {
  return (await readAll())[account]?.signedIn ?? null;
}

/** A service's accounts, the first one first: "flow" (unless removed), then every "flow-N" added. */
export async function accountsOf(service: BrowserService): Promise<BrowserAccount[]> {
  const all = await readAll();
  const first = all[service]?.removed ? [] : [service];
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

/** Add another account to a service: the first slot when it was removed, else the next free one; not signed in yet. */
export async function addAccount(service: BrowserService): Promise<BrowserAccount> {
  if ((await readAll())[service]?.removed) {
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
