import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
}

const file = () => path.join(path.dirname(profileDir('flow')), 'accounts.json');

async function readAll(): Promise<Partial<Record<BrowserAccount, Known>>> {
  try {
    return JSON.parse(await readFile(file(), 'utf8'));
  } catch {
    return {};
  }
}

async function writeAll(all: Partial<Record<BrowserAccount, Known>>): Promise<void> {
  await mkdir(path.dirname(file()), { recursive: true });
  await writeFile(file(), JSON.stringify(all, null, 2));
}

async function update(account: BrowserAccount, change: (prev: Known | undefined) => Known): Promise<void> {
  const all = await readAll();
  all[account] = change(all[account]);
  await writeAll(all);
}

/** Record what a check found. */
export async function rememberAccount(account: BrowserAccount, signedIn: boolean, email: string | null): Promise<void> {
  await update(account, (prev) => ({ ...prev, signedIn, email, checkedAt: Date.now() }));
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
  const all = await readAll();
  if (!message && !all[account]?.blocked) return;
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

/** A service's accounts, the first one first: "flow", then every "flow-N" added. */
export async function accountsOf(service: BrowserService): Promise<BrowserAccount[]> {
  const all = await readAll();
  const extra = (Object.keys(all) as BrowserAccount[])
    .map((k) => ({ k, p: parseAccount(k) }))
    .filter((x) => x.p?.service === service && x.p.slot > 1)
    .sort((a, b) => a.p!.slot - b.p!.slot)
    .map((x) => x.k);
  return [service, ...extra];
}

/** Every account of every service, as known. */
export async function knownAccounts(service: BrowserService): Promise<{ account: BrowserAccount; known: Known | null }[]> {
  const all = await readAll();
  return (await accountsOf(service)).map((account) => ({ account, known: all[account] ?? null }));
}

/** Add another account to a service: the next free slot, not signed in yet. */
export async function addAccount(service: BrowserService): Promise<BrowserAccount> {
  const taken = new Set((await accountsOf(service)).map((a) => parseAccount(a)!.slot));
  let slot = 2;
  while (taken.has(slot)) slot++;
  if (slot > MAX_ACCOUNTS) throw new Error(`At most ${MAX_ACCOUNTS} accounts per service.`);
  const account = accountKey(service, slot);
  await update(account, () => ({ signedIn: false, email: null, checkedAt: Date.now() }));
  return account;
}

/** Take an added account off the list. Its profile stays on disk (adding it again finds the login). */
export async function removeAccount(account: BrowserAccount): Promise<void> {
  if ((parseAccount(account)?.slot ?? 1) <= 1) throw new Error('The first account of a service cannot be removed; sign out instead.');
  const all = await readAll();
  delete all[account];
  await writeAll(all);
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
