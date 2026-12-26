import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import {
  placeWindows,
  accountInfo,
  attach,
  backgroundTab,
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
import { flowEnglish, readFlowCredits } from './flow';
import { probeGrok } from './grok';
import { clearNeedsLogin, markNeedsLogin } from '../accounts/health';
import { answered, askPerson, lastingCheck, needsYouMessage, raiseWindow, showTab, waitingTab } from './needsYou';
import { accountsOf, knownAccount, knownSignedIn, rememberAccount, rememberCredits, rememberOpened, type Blocked, type Credits } from './known';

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
  // muse.ai signs in on its own home page ("Log in or create an account": phone number or email of a Meta account).
  meta: 'https://muse.ai/',
  // Grok signs in with an X account, Google, Apple or an email.
  grok: 'https://grok.com/sign-in?return_to=%2Fimagine',
};

type Probe = (page: Page) => Promise<{ signedIn: boolean; email: string | null; plan?: string | null; credits?: Omit<Credits, 'at'> | null }>;

/** Off Flow: its /about page (signed out) or Google's sign-in. */
const FLOW_OUT = /flow\.google\.com\/about|accounts\.google\.com/;

/**
 * Flow: a signed-out visit bounces to /about or to Google's sign-in. Read once
 * the page has settled, not at a fixed moment: Google now and then passes a
 * signed-in visit through accounts.google.com to renew the session and comes
 * back, and a check that looked during that trip said "not signed in" (the
 * account dropped out of jobs until checked again). Signed in as soon as the
 * avatar (it carries the email) shows; signed out only when the page stays off
 * Flow for 4 seconds.
 */
const probeFlow: Probe = async (page) => {
  await page.goto(flowEnglish(BROWSER_SERVICES.flow.url), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  // Google apps label the avatar "Google Account: Name (email)".
  const avatar = page.locator('[aria-label*="@"]').first();
  let signedIn: boolean | null = null;
  let label: string | null = null;
  let offSince = 0;
  await page.waitForTimeout(1500);
  for (const until = Date.now() + 20_000; Date.now() < until; ) {
    label = await avatar.getAttribute('aria-label', { timeout: 1000 }).catch(() => null);
    if (label) {
      signedIn = true;
      break;
    }
    if (FLOW_OUT.test(page.url())) {
      offSince ||= Date.now();
      if (Date.now() - offSince >= 4000) {
        signedIn = false;
        break;
      }
    } else offSince = 0;
    await page.waitForTimeout(500);
  }
  // Settled on neither: on Flow without the avatar showing yet counts as signed in.
  signedIn ??= !FLOW_OUT.test(page.url());
  const email = label?.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0] ?? null;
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

/** A tab of the Muse sign-in: muse.ai itself, or Meta's own login and checks (meta.com, Facebook, Instagram). */
const MUSE_TAB = /^https:\/\/([a-z0-9-]+\.)*(muse\.ai|meta\.com|facebook\.com|instagram\.com)\//i;
const ON_MUSE = /^https:\/\/([a-z0-9-]+\.)*muse\.ai\//i;

/**
 * Muse (muse.ai): signed out, the home page is the sign-in — a "Log in"
 * button and a "Mobile number or email" field (checked 2026-10-27); signed in,
 * it is the agent. The account's name is not on the page in a stable place, so
 * no email is read.
 */
const probeMeta: Probe = async (page) => {
  // A muse.ai tab already open is read as it is (see accountStatus): loading muse.ai again
  // starts a new login session and cancels the one being typed in ("Your login session expired").
  if (!MUSE_TAB.test(page.url())) {
    await page.goto(BROWSER_SERVICES.meta.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // The page decides who is there after load.
    await page.waitForTimeout(4000);
  }
  const loginButtons = await page
    .locator('a:visible, button:visible, input:visible')
    .evaluateAll(
      (els) =>
        els.filter((e) => /^(log in|sign up)$/i.test((e.textContent ?? '').trim()) || /mobile number or email/i.test(e.getAttribute('placeholder') ?? '')).length,
    )
    .catch(() => 0);
  // On Meta's login or a check (a code, a password): still signing in.
  const onAuth = !ON_MUSE.test(page.url());
  return { signedIn: !loginButtons && !onAuth, email: null };
};

const PROBE: Record<BrowserService, Probe> = {
  flow: probeFlow,
  chatgpt: probeChatGPT,
  meta: probeMeta,
  grok: probeGrok,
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
    // No Chrome profile here yet (account list restored or copied from another computer, sign-ins
    // never are): whatever the list remembers was signed in elsewhere, not in this profile.
    const known = existsSync(path.join(base.profile, 'Local State')) ? await knownAccount(service) : null;
    return {
      ...base,
      running: false,
      signedIn: false,
      email: null,
      url: null,
      remembered: known ? await knownSignedIn(service) : false,
      credits: known?.credits ?? null,
      blocked: known?.blocked ?? null,
    };
  }
  return exclusive(
    service,
    async () => {
      const { browser, context } = await attach(service);
      // Muse: read the muse.ai tab that is open (the person may be signing in there) instead of
      // loading the site in another tab, which would cancel that sign-in.
      const reuse =
        info.service === 'meta' ? (context.pages().find((p) => ON_MUSE.test(p.url())) ?? context.pages().find((p) => MUSE_TAB.test(p.url()))) : undefined;
      const page = reuse ?? (await backgroundTab(browser, context));
      let keep = Boolean(reuse);
      // A check only the person can answer hides whether the account is signed in: shown, and the last answer kept.
      const ask = async (what: string): Promise<AccountStatus> => {
        keep = (await askPerson(service, page, needsYouMessage(service, what))) || keep;
        const known = await knownAccount(service);
        return { ...base, running: true, signedIn: known?.signedIn ?? false, email: known?.email ?? null, url: page.url(), credits: known?.credits ?? null, blocked: known?.blocked ?? null };
      };
      try {
        const before = await knownAccount(service);
        const { credits, ...found } = await PROBE[info.service](page);
        const what = await lastingCheck(page);
        if (what) return await ask(what);
        // Kept for when the browser is closed: the model picker reads it (known.ts).
        await rememberAccount(service, found.signedIn, found.email).catch(() => {});
        // Health (lib/accounts/health.ts): a signed-out window is left out of jobs until it is signed in.
        if (found.signedIn) clearNeedsLogin(`browser:${service}`);
        else {
          markNeedsLogin(`browser:${service}`, `${info.name} is not signed in.`);
          // Not signed in: its window must be where the person can sign in (not off the screen).
          if (await placeWindows(browser, 'reveal').catch(() => 0)) await raiseWindow(service);
        }
        // The check in its window was answered while nobody watched (the app restarted meanwhile).
        const wasAsked = Boolean(before?.blocked?.needsYou);
        if (wasAsked && found.signedIn && !(await waitingTab(context, page))) await answered(service);
        // Just signed in: the window has done its work and goes out of the way.
        if (found.signedIn && before?.signedIn !== true) await placeWindows(browser, 'hide').catch(() => {});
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
        const what = await lastingCheck(page, 5000);
        if (what) return await ask(what);
        return { ...base, running: true, signedIn: false, email: null, url: null, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (!keep) await page.close().catch(() => {});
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
  // Signed in already ("Open window"): shown as it is, not sent to the sign-in page.
  if (await knownSignedIn(service)) return showAccount(service);
  const signIn = SIGN_IN_URL[accountInfo(service).service];
  const wasUp = await chromeIsUp(service);
  await openChrome(service, signIn);
  // Back on the screen: job windows are kept off it (chrome.ts placeWindows), and Chrome
  // may reopen a window where it was last.
  const { browser, context } = await attach(service, { show: true });
  try {
    await placeWindows(browser, 'show').catch(() => {});
    const page = context.pages()[0] ?? (await context.newPage());
    if (wasUp) await page.goto(signIn, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.bringToFront();
    await raiseWindow(service);
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Bring the account's window on the screen, over the others, as it is (nothing is loaded in
 * it): on the tab that waits for the person when there is one, else on the service's page.
 * Jobs leave it there for a while (known.ts rememberOpened), then put it away again.
 */
export async function showAccount(service: BrowserAccount): Promise<void> {
  await rememberOpened(service);
  const { browser, context } = await attach(service, { show: true });
  try {
    const host = new URL(BROWSER_SERVICES[accountInfo(service).service].url).host;
    const pages = context.pages();
    const page = (await waitingTab(context))?.page ?? pages.find((p) => p.url().includes(host)) ?? pages[0] ?? (await context.newPage());
    await showTab(service, page);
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
 * connect starts from a fresh sign-in. Works with the window closed too (it is
 * opened for the moment, then closed again).
 */
export async function disconnectAccount(service: BrowserAccount): Promise<void> {
  const wasUp = await chromeIsUp(service);
  const { browser, context } = await attach(service);
  try {
    await context.clearCookies();
    await rememberAccount(service, false, null).catch(() => {});
    markNeedsLogin(`browser:${service}`, 'Signed out on the Accounts page.');
  } finally {
    await browser.close().catch(() => {});
    if (!wasUp) await closeChromeNow(service).catch(() => {});
  }
}
