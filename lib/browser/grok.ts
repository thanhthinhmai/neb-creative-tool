import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { accountInfo, attach, backgroundTab, BrowserBusy, busyHere, exclusive, type BrowserAccount } from './chrome';
import { knownAccounts, rememberAccount, rememberBlocked } from './known';
import { askPerson, isNeedsYou, lastingCheck, needsYouMessage, showTab } from './needsYou';
import { clearNeedsLogin, markNeedsLogin, noteFailure, noteStart, noteStrike, noteSuccess, NEEDS_YOU_REASON, orderOrWait, restNow } from '../accounts/health';
import { applyPriority } from '../accounts/priority';
import { logSwitch } from '../accounts/events';
import { parseResetAt } from './resetTime';

/**
 * Grok Imagine (grok.com/imagine) in a Chrome window signed in to the
 * person's own Grok account — the "grok" browser service (lib/browser/chrome.ts).
 *
 * A clip: a new tab on /imagine, the composer set to Video (audio off, the
 * resolution, length and aspect), the starter frame uploaded (and the last
 * frame, when the shot has one), the prompt
 * typed and sent; the page moves to the new post, and its clip is fetched
 * with the browser's cookies once it plays.
 *
 * The composer, read on the live page (Nov 2026): a contenteditable
 * "Ask Grok anything", buttons labelled Upload / Submit / Image / Video,
 * "Video audio" (aria-pressed), "Video resolution" (480p | 720p),
 * "Video duration" (6s | 10s | 15s) and "Aspect Ratio" (2:3, 3:2, 1:1, 9:16,
 * 16:9) opening menus of role=menuitemradio. Signed out, the page shows
 * "Sign in" / "Sign up" links.
 */

const HOME = 'https://grok.com/imagine';
const SIGN_IN_LINK = 'a[href^="/sign-in"]:visible, a[href^="/sign-up"]:visible';
const COMPOSER = '[aria-label="Ask Grok anything"][contenteditable=true], [aria-label="Ask Grok anything"]';
const TIMEOUT_MS = Number(process.env.GROK_BROWSER_TIMEOUT_MS ?? 8 * 60 * 1000);
/** 720p needs a paid plan on some accounts; 480p is used when 720p cannot be picked. */
export const GROK_BROWSER_RESOLUTION = process.env.GROK_BROWSER_RESOLUTION || '720p';
/** The lengths Grok Imagine's duration menu offers. */
export const GROK_BROWSER_LENGTHS = [6, 10, 15] as const;
const POLL_MS = 2500;

export const GROK_NOT_SIGNED_IN = 'Grok is not signed in.';
/** The start of the error when the account is at its video limit for now. */
export const GROK_AT_LIMIT = 'Grok: video limit reached';
const LIMIT_TEXT = /usage limit reached|limit reached|reached (your|the) .*limit|out of (free )?(generations|credits)|upgrade to (supergrok|premium)|try again (in|later|after)|rate limit/i;
const REFUSED_TEXT = /content moderated|moderat(ed|ion)|violat|not allowed|can'?t (generate|create) (this|that)|unable to generate/i;

export interface GrokResult {
  data: Buffer;
  ext: string;
  durationS: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled by user'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled by user'))), { once: true });
  });
}

async function dismissNotices(page: Page): Promise<void> {
  for (const sel of ['button:has-text("Reject All")', 'button[aria-label="Dismiss cookie notice"]']) {
    const b = page.locator(sel).first();
    if (await b.isVisible().catch(() => false)) await b.click({ timeout: 2000 }).catch(() => {});
  }
}

async function isSignedOut(page: Page): Promise<boolean> {
  return (await page.locator(SIGN_IN_LINK).count().catch(() => 0)) > 0 || /\/sign-(in|up)/.test(page.url());
}

export async function probeGrok(page: Page): Promise<{ signedIn: boolean; email: string | null }> {
  if (!/^https:\/\/grok\.com\/imagine/.test(page.url())) {
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  }
  // The prompt box shows for both; the sign-in links only signed out.
  await page.locator(COMPOSER).first().waitFor({ timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const signedIn = !(await isSignedOut(page));
  // The sidebar's account button is labelled "Account menu, <name>": the name stands in for an email.
  const label = signedIn
    ? await page
        .locator('button[aria-label^="Account menu"]')
        .first()
        .getAttribute('aria-label', { timeout: 3000 })
        .catch(() => null)
    : null;
  const name = label?.replace(/^Account menu,?\s*/, '').trim() || null;
  return { signedIn, email: name };
}

const MENU_ITEM = '[role=menuitemradio]:visible';

/** No menu left open (a closing one still lists its items, and they were mistaken for the next menu's). */
async function menusClosed(page: Page): Promise<void> {
  for (let i = 0; i < 20 && (await page.locator(MENU_ITEM).count().catch(() => 0)); i++) {
    if (i === 6) await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
}

/** Open one of the composer's menus and pick the item whose text starts with `value`. Returns false when it cannot be picked. */
async function pickMenu(page: Page, label: string, value: string): Promise<boolean> {
  const button = page.locator(`form button[aria-label="${label}"]`).first();
  if (!(await button.isVisible().catch(() => false))) throw new Error(`Grok: the "${label}" control is not on the page — has Grok Imagine changed?`);
  if ((await button.innerText().catch(() => '')).trim().startsWith(value)) return true;
  await menusClosed(page);
  await button.click();
  const item = page.locator(MENU_ITEM).filter({ hasText: new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
  await item.waitFor({ timeout: 3000 }).catch(() => {});
  const ok = (await item.count()) > 0 && !(await item.getAttribute('aria-disabled').catch(() => null)) && !(await item.getAttribute('data-disabled').catch(() => null));
  if (ok) await item.click();
  else await page.keyboard.press('Escape');
  await menusClosed(page);
  return ok && (await button.innerText().catch(() => '')).trim().startsWith(value);
}

async function setPressed(page: Page, label: string, on: boolean): Promise<void> {
  const b = page.locator(`form button[aria-label="${label}"]`).first();
  if (!(await b.isVisible().catch(() => false))) return;
  if (((await b.getAttribute('aria-pressed')) === 'true') !== on) await b.click();
}

/** Grok's aspect menu has 2:3, 3:2, 1:1, 9:16 and 16:9: the app's formats are all there. */
const aspectOf = (a: string) => (a === '16:9' || a === '1:1' || a === '9:16' ? a : '9:16');

/**
 * The finished clip of this post: Grok files it as
 * assets.grok.com/users/<user>/generated/<post id>/generated_video.mp4. The
 * post page also plays the user's other clips (the recent ones), so only the
 * one under this post's id counts. Null while it is not ready.
 */
function postVideo(page: Page, postId: string, minS: number): Promise<string | null> {
  return page.evaluate(
    ({ postId, minS }) =>
      [...document.querySelectorAll('video')]
        .filter((v) => (v.currentSrc || v.src).includes(`/generated/${postId}/`) && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration >= minS)
        .map((v) => v.currentSrc || v.src)[0] ?? null,
    { postId, minS },
  );
}

/** Text on the page that says why no video came (a refusal or a limit), if any. */
async function pageNotice(page: Page): Promise<string | null> {
  const text = await page
    .locator('[role=alert], [role=status], [data-sonner-toast], li[data-type]')
    .allInnerTexts()
    .catch(() => [] as string[]);
  const all = text.join(' · ').replace(/\s+/g, ' ').trim();
  if (LIMIT_TEXT.test(all) || REFUSED_TEXT.test(all)) return all.slice(0, 300);
  // The limit shows as an overlay on the post ("Usage limit reached" + Upgrade / Add credits), not a toast.
  const overlay = await page
    .getByText(/usage limit reached/i)
    .first()
    .innerText({ timeout: 300 })
    .catch(() => '');
  if (overlay) return overlay.slice(0, 300);
  const inline = await page
    .getByText(REFUSED_TEXT)
    .first()
    .innerText({ timeout: 300 })
    .catch(() => '');
  return inline ? inline.slice(0, 300) : null;
}

/**
 * The file, fetched with the browser's own cookies: a fetch from inside the
 * page is refused (403, the asset host does not allow it cross-origin), the
 * browser's request context is not.
 */
async function readVideo(page: Page, src: string): Promise<{ data: Buffer; ext: string }> {
  const res = await page.context().request.get(src, { timeout: 120_000 });
  if (!res.ok()) throw new Error(`Grok: the video download was refused (${res.status()}).`);
  const data = await res.body();
  if (data.length < 20_000) throw new Error(`Grok: the video file came back too small (${data.length} bytes).`);
  return { data, ext: /webm/.test(res.headers()['content-type'] ?? '') ? 'webm' : 'mp4' };
}

/** Put a file in through the control that opens the file picker (the last frame has no input of its own). */
async function uploadVia(page: Page, label: string, file: string): Promise<boolean> {
  const control = page.locator(`form button[aria-label="${label}"]`).first();
  if (!(await control.isVisible().catch(() => false))) return false;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), control.click()]);
  await chooser.setFiles(file);
  return true;
}

/** Clips handed back already: a "new" video with the same bytes was read off another job. */
const delivered = new Set<string>();
const fingerprint = (data: Buffer) => createHash('sha1').update(data).digest('hex');

/** The Grok accounts in the order a clip should try them: not blocked first, then the order they were added (or the user's). */
async function grokOrder(): Promise<BrowserAccount[]> {
  const list = await orderOrWait('Grok', await knownAccounts('grok'), (x) => `browser:${x.account}`);
  const usable = list.filter(({ known }) => known?.signedIn !== false);
  const pool = usable.length ? usable : list.slice(0, 1);
  const ranked = pool
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => Number(Boolean(a.known?.blocked)) - Number(Boolean(b.known?.blocked)) || a.i - b.i)
    .map((x) => x.account);
  return applyPriority('browser:grok', ranked, (a) => `browser:${a}`);
}

export interface GrokVideoArgs {
  prompt: string;
  aspectRatio: string;
  lengthS: number;
  startFile: string;
  /** The shot's last frame, through "Add last frame"; none = the model ends where it likes. */
  endFile?: string | null;
}

/**
 * One clip on one of the Grok accounts: a free one first, else wait for the
 * best. Signed out or at its limit, the next account takes the clip; a
 * refused prompt is not passed on (it would be refused again).
 */
export async function grokVideo(args: GrokVideoArgs, signal?: AbortSignal): Promise<GrokResult> {
  const order = await grokOrder();
  if (!order.length) throw new Error('Grok: no account is connected. Open Accounts and connect Grok · browser.');
  const tried = new Set<BrowserAccount>();
  let last: unknown = null;
  for (const wait of [false, true]) {
    for (const account of order) {
      if (tried.has(account) || (!wait && order.length > 1 && busyHere(account))) continue;
      try {
        const out = await videoOn(account, args, signal, wait || order.length === 1 ? undefined : 0);
        await rememberBlocked(account, null).catch(() => {});
        noteSuccess(`browser:${account}`);
        clearNeedsLogin(`browser:${account}`);
        return out;
      } catch (err) {
        if (err instanceof BrowserBusy) continue;
        tried.add(account);
        const message = err instanceof Error ? err.message : String(err);
        const id = `browser:${account}`;
        const signedOut = message.startsWith(GROK_NOT_SIGNED_IN);
        const atLimit = message.startsWith(GROK_AT_LIMIT);
        if (signedOut) {
          await rememberAccount(account, false, null).catch(() => {});
          markNeedsLogin(id, `${accountInfo(account).name} is not signed in.`);
        }
        const needsYou = isNeedsYou(message);
        // The person has to answer something in its window (shown by the job): the others work meanwhile.
        if (needsYou) noteFailure(id, { kind: 'quota', reason: NEEDS_YOU_REASON });
        if (atLimit) {
          await rememberBlocked(account, `${accountInfo(account).name}: ${message.slice(0, 200)}`).catch(() => {});
          if (!restNow(id)) noteStrike(id, 'video limit');
          const resetAt = parseResetAt(message);
          noteFailure(id, resetAt ? { kind: 'rate', reason: 'video limit', resetAt } : { kind: 'quota', reason: 'video limit' });
        }
        if (signal?.aborted || !(signedOut || atLimit || needsYou)) throw err;
        last = err;
        if (order.some((a) => !tried.has(a))) {
          console.warn(`[grok] ${accountInfo(account).name}: ${message.slice(0, 120)} — trying the next account`);
          logSwitch(id, message.slice(0, 160));
        }
      }
    }
  }
  throw last ?? new Error('Grok: no account is usable. Open Accounts and connect one.');
}

function videoOn(account: BrowserAccount, args: GrokVideoArgs, signal: AbortSignal | undefined, waitMs: number | undefined): Promise<GrokResult> {
  return exclusive(
    account,
    async () => {
      if (signal?.aborted) throw new Error('Cancelled by user');
      const { browser, context } = await attach(account);
      // A tab of its own, closed afterwards; the user's own tab is left as it was.
      const page = await backgroundTab(browser, context);
      // Left open when it shows a sign-in or a check the person has to answer.
      let keep = false;
      let sent = false;
      try {
        await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        const composer = page.locator(COMPOSER).first();
        await composer.waitFor({ timeout: 30_000 });
        await page.waitForTimeout(1200);
        await dismissNotices(page);
        if (await isSignedOut(page)) throw new Error(`${GROK_NOT_SIGNED_IN} Open Accounts and connect ${accountInfo(account).name}.`);

        // Video, no sound (clips are muted under the run's soundtrack), the length, size and shape.
        await setPressed(page, 'Video', true);
        await page.locator('form button[aria-label="Video duration"]').first().waitFor({ timeout: 10_000 });
        await setPressed(page, 'Video audio', false);
        const length = GROK_BROWSER_LENGTHS.find((l) => l >= args.lengthS) ?? GROK_BROWSER_LENGTHS[GROK_BROWSER_LENGTHS.length - 1];
        if (!(await pickMenu(page, 'Video duration', `${length}s`))) throw new Error(`Grok: the ${length}s length cannot be picked on ${accountInfo(account).name}.`);
        if (!(await pickMenu(page, 'Video resolution', GROK_BROWSER_RESOLUTION)) && GROK_BROWSER_RESOLUTION !== '480p') {
          await pickMenu(page, 'Video resolution', '480p');
        }
        await pickMenu(page, 'Aspect Ratio', aspectOf(args.aspectRatio));

        // The starter frame, then the last frame when the shot has one.
        await page.locator('form input[type=file]').first().setInputFiles(args.startFile);
        await waitForUpload(page, 1);
        if (args.endFile) {
          if (!(await uploadVia(page, 'Add last frame', args.endFile))) {
            console.warn('[grok] no "Add last frame" control on the page: animating from the starter frame only.');
          } else await waitForUpload(page, 2);
        }

        await composer.click();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.press('Backspace');
        await page.keyboard.insertText(args.prompt);
        const submit = page.locator('form button[aria-label="Submit"]').first();
        for (let i = 0; i < 60 && (await submit.isDisabled().catch(() => false)); i++) await page.waitForTimeout(500);
        if (await submit.isDisabled().catch(() => false)) {
          throw new Error((await pageNotice(page)) ? `${GROK_AT_LIMIT}: ${await pageNotice(page)}` : 'Grok: the Submit button stayed disabled.');
        }
        await submit.click();
        sent = true;
        noteStart(`browser:${account}`);
        const sentAt = Date.now();

        // Sent: the page moves to the new post (/imagine/post/<id>), where the clip appears when made.
        const deadline = sentAt + TIMEOUT_MS;
        let postId: string | null = null;
        while (Date.now() < deadline) {
          await sleep(POLL_MS, signal);
          const notice = await pageNotice(page);
          if (notice && LIMIT_TEXT.test(notice)) throw new Error(`${GROK_AT_LIMIT}: ${notice}`);
          if (notice && REFUSED_TEXT.test(notice)) throw new Error(`Grok refused the clip: ${notice}`);
          if (await isSignedOut(page)) throw new Error(`${GROK_NOT_SIGNED_IN} Open Accounts and connect ${accountInfo(account).name}.`);
          postId ??= /\/imagine\/post\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? null;
          if (!postId) {
            if (Date.now() - sentAt > 60_000) {
              // What the page shows, for the error: a notice we do not know yet, a dialog, a changed composer.
              const shot = path.join(os.tmpdir(), `grok-nostart-${Date.now()}.png`);
              // Short: a minimized window may not paint, and this is only for the error text.
              await page.screenshot({ path: shot, fullPage: true, timeout: 10_000 }).catch(() => {});
              const text = (await page.locator('body').innerText().catch(() => '')).replace(/s+/g, ' ').slice(0, 300);
              throw new Error(`Grok: the clip did not start (the page stayed on the composer). Screenshot ${shot}. Page: ${text}`);
            }
            continue;
          }
          const src = await postVideo(page, postId, Math.max(1, length - 1.5));
          if (!src) continue;
          const vid = await readVideo(page, src);
          const print = fingerprint(vid.data);
          if (delivered.has(print)) throw new Error('Grok: the clip on the page is one already handed back for another shot.');
          delivered.add(print);
          return { ...vid, durationS: length };
        }
        throw new Error(`Grok: no video after ${Math.round(TIMEOUT_MS / 1000)}s${postId ? ` (post ${postId})` : ''}.`);
      } catch (err) {
        if (signal?.aborted) throw err;
        const signedOut = err instanceof Error && err.message.startsWith(GROK_NOT_SIGNED_IN);
        const what = await lastingCheck(page);
        if (what) {
          const asked = needsYouMessage(account, what);
          keep = await askPerson(account, page, asked);
          // Already sent: the error stays what it was, so no other account makes it a second time.
          if (!sent) throw new Error(asked);
        } else if (signedOut) {
          keep = true;
          // Its window comes on the screen, on this tab, for the sign-in.
          await showTab(account, page).catch(() => {});
        }
        throw err;
      } finally {
        if (!keep) await page.close().catch(() => {});
        await browser.close().catch(() => {});
      }
    },
    waitMs === undefined ? undefined : { waitMs },
  );
}

/** `count` frames show in the composer and nothing over them is still loading. */
async function waitForUpload(page: Page, count: number): Promise<void> {
  const form = page.locator('form').first();
  let quiet = 0;
  for (const until = Date.now() + 60_000; Date.now() < until; ) {
    await page.waitForTimeout(500);
    const { images, busy } = await form.evaluate((root) => ({
      images: [...root.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth > 0).length,
      busy: root.querySelectorAll('[aria-busy="true"], [role=progressbar], .animate-spin').length,
    }));
    quiet = images >= count && busy === 0 ? quiet + 1 : 0;
    if (quiet >= 2) return;
  }
  throw new Error(count > 1 ? 'Grok: the last frame did not finish uploading.' : 'Grok: the starter frame did not finish uploading.');
}
