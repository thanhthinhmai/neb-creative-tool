import type { Page } from 'playwright-core';
import {
  accountInfo,
  attach,
  BROWSER_SERVICES,
  BrowserBusy,
  chromeIsUp,
  closeChromeNow,
  exclusive,
  openChrome,
  profileDir,
  type BrowserAccount,
  type BrowserService,
} from './chrome';
import { readFlowCredits } from './flow';
import { clearNeedsLogin, markNeedsLogin } from '../accounts/health';
import { accountsOf, knownAccount, knownSignedIn, rememberAccount, rememberCredits, type Blocked, type Credits } from './known';

/**
 * Whether a service's Chrome is running and signed in — what the Accounts
 * page shows. Checked in a scratch tab of that Chrome, closed afterwards, so
 * the window the user is looking at is left alone.
 */

export interface AccountStatus {
  /** The account: "flow", or "flow-2"… for the next accounts of a service. */
  service: BrowserAccount;
  /** The service it belongs to. */
  kind: BrowserService;
  /** 1 for the first account of the service. */
  slot: number;
  name: string;
  running: boolean;
  signedIn: boolean;
  email: string | null;
  /** The subscription the account is on (ChatGPT: free, plus, pro, …), when the service says. */
  plan?: string | null;
  url: string | null;
  profile: string;
  checkedAt: number;
  error?: string;
  /** Browser closed: whether it was signed in at the last check (the login is kept in the profile). */
  remembered?: boolean | null;
  /** The credits the service showed at the last read (Flow). */
  credits?: Credits | null;
  /** What the service waits on from the account holder (a notice to answer, no credits). */
  blocked?: Blocked | null;
  /** A job is using the browser right now; the rest is from the last check. */
  busy?: boolean;
  /** Signed in to the same account as another slot of this service: two windows on one account rotate nothing. */
  sameAs?: string | null;
}

/** Where to send someone to sign in, per service. */
const SIGN_IN_URL: Record<BrowserService, string> = {
  flow: 'https://accounts.google.com/ServiceLogin?continue=https://flow.google.com/',
  chatgpt: 'https://chatgpt.com/auth/login',
};

type Probe = (page: Page) => Promise<{ signedIn: boolean; email: string | null; plan?: string | null; credits?: Omit<Credits, 'at'> | null }>;

/** Flow: a signed-out visit bounces to /about or to Google's sign-in. */
const probeFlow: Probe = async (page) => {
  await page.goto(BROWSER_SERVICES.flow.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  // Flow decides after load whether to show the app or bounce to /about.
  await page.waitForTimeout(3500);
  const signedIn = !/flow\.google\.com\/about|accounts\.google\.com/.test(page.url());
  // Google apps label the avatar "Google Account: Name (email)".
  let email: string | null = null;
  if (signedIn) {
    const label = await page
      .locator('[aria-label*="@"]')
      .first()
      .getAttribute('aria-label', { timeout: 3000 })
      .catch(() => null);
    email = label?.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0] ?? null;
  }
  const credits = signedIn ? await readFlowCredits(page).catch(() => null) : null;
  return { signedIn, email, credits };
};

interface ChatGPTSession {
  user?: { email?: string };
  account?: { planType?: string };
  accessToken?: string;
}

/**
 * ChatGPT: the site's own session endpoint, read from inside the tab so it
 * carries the profile's cookies. Signed in, it names the user and the plan;
 * signed out, it is `{}`. The page can sit on Cloudflare's check for a moment
 * after load, when the endpoint is not reachable yet, so it is tried again.
 */
const probeChatGPT: Probe = async (page) => {
  await page.goto(BROWSER_SERVICES.chatgpt.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  let session: ChatGPTSession | null = null;
  for (let attempt = 0; attempt < 4 && !session; attempt++) {
    if (attempt) await page.waitForTimeout(2000);
    session = await page
      .evaluate(async () => {
        const res = await fetch('/api/auth/session', { credentials: 'include' });
        if (!res.ok || !res.headers.get('content-type')?.includes('json')) return null;
        return (await res.json()) as ChatGPTSession;
      })
      .catch(() => null);
  }
  if (!session) throw new Error('ChatGPT did not answer its session check (still on the Cloudflare check?).');
  const signedIn = Boolean(session.accessToken && session.user);
  return {
    signedIn,
    email: signedIn ? (session.user?.email ?? null) : null,
    plan: signedIn ? (session.account?.planType ?? null) : null,
  };
};

const PROBE: Record<BrowserService, Probe> = {
  flow: probeFlow,
  chatgpt: probeChatGPT,
};

/** Another account of the same service signed in to this email, by name. */
async function sameEmailAs(account: BrowserAccount, email: string | null): Promise<string | null> {
  if (!email) return null;
  for (const other of await accountsOf(accountInfo(account).service)) {
    if (other === account) continue;
    if ((await knownAccount(other))?.email?.toLowerCase() === email.toLowerCase()) return accountInfo(other).name;
  }
  return null;
}

export async function accountStatus(service: BrowserAccount): Promise<AccountStatus> {
  const info = accountInfo(service);
  const base = {
    service,
    kind: info.service,
    slot: info.slot,
    name: info.name,
    profile: profileDir(service),
    checkedAt: Date.now(),
  };
  if (!(await chromeIsUp(service))) {
    const known = await knownAccount(service);
    return {
      ...base,
      running: false,
      signedIn: false,
      email: null,
      url: null,
      remembered: await knownSignedIn(service),
      credits: known?.credits ?? null,
      blocked: known?.blocked ?? null,
    };
  }
  return exclusive(
    service,
    async () => {
      const { browser, context } = await attach(service);
      const page = await context.newPage();
      try {
        const { credits, ...found } = await PROBE[info.service](page);
        // Kept for when the browser is closed: the model picker reads it (known.ts).
        await rememberAccount(service, found.signedIn, found.email).catch(() => {});
        // Health (lib/accounts/health.ts): a signed-out window is left out of jobs until it is signed in.
        if (found.signedIn) clearNeedsLogin(`browser:${service}`);
        else markNeedsLogin(`browser:${service}`, `${info.name} is not signed in.`);
        if (credits) await rememberCredits(service, credits).catch(() => {});
        const known = await knownAccount(service);
        return {
          ...base,
          running: true,
          ...found,
          url: page.url(),
          credits: known?.credits ?? null,
          blocked: known?.blocked ?? null,
          sameAs: await sameEmailAs(service, found.email),
        };
      } catch (err) {
        return { ...base, running: true, signedIn: false, email: null, url: null, error: err instanceof Error ? err.message : String(err) };
      } finally {
        await page.close().catch(() => {});
        await browser.close().catch(() => {}); // detaches; Chrome stays open
      }
    },
    // A worker may hold the window for minutes: answer from memory rather than hang.
    { waitMs: 5000 },
  ).catch(async (err) => {
    if (!(err instanceof BrowserBusy)) throw err;
    const known = await knownAccount(service);
    return {
      ...base,
      running: true,
      signedIn: known?.signedIn ?? false,
      email: known?.email ?? null,
      url: null,
      busy: true,
      remembered: known?.signedIn ?? null,
      credits: known?.credits ?? null,
      blocked: known?.blocked ?? null,
    };
  });
}

/** Open the account's Chrome on its sign-in page and bring it to the front. */
export async function connectAccount(service: BrowserAccount): Promise<void> {
  const signIn = SIGN_IN_URL[accountInfo(service).service];
  const wasUp = await chromeIsUp(service);
  await openChrome(service, signIn);
  if (!wasUp) return;
  const { browser, context } = await attach(service);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(signIn, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.bringToFront();
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Close the service's Chrome. The login stays in its profile for next time. */
export async function closeChrome(service: BrowserAccount): Promise<void> {
  await closeChromeNow(service);
}

/**
 * Sign out by clearing the service's cookies in its profile — the next
 * connect starts from a fresh sign-in.
 */
export async function disconnectAccount(service: BrowserAccount): Promise<void> {
  const { browser, context } = await attach(service);
  try {
    await context.clearCookies();
    await rememberAccount(service, false, null).catch(() => {});
    markNeedsLogin(`browser:${service}`, 'Signed out on the Accounts page.');
  } finally {
    await browser.close().catch(() => {});
  }
}
