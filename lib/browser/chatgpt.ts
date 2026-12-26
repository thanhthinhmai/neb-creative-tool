import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Locator, Page } from 'playwright-core';
import { accountInfo, attach, backgroundTab, BrowserBusy, busyHere, exclusive, type BrowserAccount } from './chrome';
import { knownAccounts, rememberAccount, rememberBlocked } from './known';
import { askPerson, isNeedsYou, lastingCheck, needsYouMessage, showTab } from './needsYou';
import { clearNeedsLogin, markNeedsLogin, noteFailure, noteStart, noteStrike, noteSuccess, NEEDS_YOU_REASON, orderOrWait, restNow } from '../accounts/health';
import { applyPriority } from '../accounts/priority';
import { parseResetAt } from './resetTime';
import { logSwitch } from '../accounts/events';

/**
 * Images from ChatGPT, drawn in the user's own signed-in Chrome (chrome.ts),
 * on their ChatGPT plan.
 *
 * One new chat per image: the reference images are attached, the prompt is
 * sent with an instruction to draw rather than discuss, and the reply is
 * awaited until ChatGPT stops writing. The picture it drew is the largest new
 * image outside our own message; it is read inside the tab, because ChatGPT's
 * file URLs need the session's cookies.
 *
 * Selectors go by ids, aria labels and roles, which have outlived ChatGPT's
 * layout changes better than class names, and cover both the desktop composer
 * (a contenteditable "Ask ChatGPT", earlier #prompt-textarea) and the
 * narrow-window one (textarea#mobile-composer-prompt).
 *
 * CHATGPT_TEMPORARY_CHAT=1 draws in temporary chats, kept out of the user's
 * history; off by default until it is known to draw images on every plan.
 */

const HOME = 'https://chatgpt.com/';
const TIMEOUT_MS = Number(process.env.CHATGPT_IMAGE_TIMEOUT_MS ?? 5 * 60 * 1000);
const TEMPORARY = process.env.CHATGPT_TEMPORARY_CHAT === '1';
const POLL_MS = 2500;

const COMPOSER =
  '[contenteditable=true][aria-label="Ask ChatGPT"], #prompt-textarea, textarea#mobile-composer-prompt, textarea[aria-label="Chat with ChatGPT"], [contenteditable=true][role=textbox]';
const SEND =
  'button[aria-label="Send"], button[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="Send message"], #composer-submit-button';
const STOP = 'button[data-testid="stop-button"], button[aria-label^="Stop"]';
// The attach input, never the camera one ("Take a photo", capture=environment):
// both accept image/*, and the camera input is single-file, so a pick by DOM
// order handed it three files and the upload failed.
const ATTACH_INPUT = 'input[type=file][aria-label="Attach photos"]';
const FILE_INPUT = 'input[type=file][multiple]:not([capture]), input[type=file]:not([capture]):not([accept]), input[type=file][accept*="image"]:not([capture])';

/** The composer's attach input: the labelled one when the page has it, else any non-camera file input. */
async function attachInput(page: Page) {
  const labelled = page.locator(ATTACH_INPUT).first();
  if (await labelled.count()) return labelled;
  return page.locator(FILE_INPUT).first();
}

export interface ChatGPTResult {
  data: Buffer;
  ext: string;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled by user'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled by user'))), { once: true });
  });
}

function shape(aspect: string): string {
  if (aspect === '1:1') return 'Square 1:1 image (1024x1024).';
  if (aspect === '16:9') return 'Horizontal 16:9 landscape image (1536x1024 or wider).';
  return 'Vertical 9:16 portrait image (1024x1536 or taller).';
}

/** What is sent: the shot's prompt, framed so ChatGPT draws at once instead of asking. */
function message(prompt: string, aspect: string, refs: number): string {
  return [
    'Generate one image now with the image generation tool. Do not ask questions and do not reply with text.',
    // A Social template instruction says what each image is for itself ("image 2
    // only shows the design; ignore its framing"). The generic line contradicted
    // it, and the model took the product photo's close framing too.
    refs && !prompt.startsWith('Image 1 is a real photograph.')
      ? `Use the ${refs} attached image(s) as references: keep the product, packaging, faces and clothing exactly as they appear.`
      : '',
    shape(aspect),
    '',
    prompt,
  ]
    .filter((l, i) => l || i > 2)
    .join('\n');
}

async function firstVisible(page: Page, selector: string, timeout = 20_000): Promise<Locator> {
  const all = page.locator(selector);
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    for (let i = 0; i < (await all.count()); i++) {
      const el = all.nth(i);
      if (await el.isVisible().catch(() => false)) return el;
    }
    await page.waitForTimeout(400);
  }
  throw new Error(`ChatGPT: nothing on the page matches ${selector.split(',')[0]} — has the page changed?`);
}

/**
 * Wait until the attached images are in: each shows in the composer, and the
 * upload spinners over them are gone. Send stays enabled meanwhile, and a
 * message sent mid-upload goes without its pictures — ChatGPT answered "Please
 * upload the two reference images" instead of drawing. Uploads took ~3s.
 */
async function uploadsDone(page: Page, composer: Locator, count: number): Promise<void> {
  const form = composer.locator('xpath=ancestor::form[1]');
  const scope = (await form.count()) ? form : page.locator('body');
  let quiet = 0;
  for (const until = Date.now() + 60_000; Date.now() < until;) {
    await page.waitForTimeout(500);
    const { images, busy } = await scope.evaluate((root) => ({
      images: root.querySelectorAll('img').length,
      busy: root.querySelectorAll('[aria-busy="true"], [role=progressbar], svg circle').length,
    }));
    quiet = images >= count && busy === 0 ? quiet + 1 : 0;
    if (quiet >= 2) return;
  }
  throw new Error(`ChatGPT: the ${count} reference image(s) did not finish uploading.`);
}

async function dismissNotices(page: Page): Promise<void> {
  for (const sel of ['button:has-text("Reject non-essential")', 'button:has-text("Stay logged out")']) {
    const b = page.locator(sel).first();
    if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
  }
}

async function signedIn(page: Page): Promise<boolean> {
  const session = await page
    .evaluate(async () => {
      const res = await fetch('/api/auth/session', { credentials: 'include' });
      return res.ok ? ((await res.json()) as { accessToken?: string }) : null;
    })
    .catch(() => null);
  return Boolean(session?.accessToken);
}

interface Pic {
  src: string;
  width: number;
  /** The reply's own state where ChatGPT marks it ("complete"), else null. */
  state: string | null;
}

/**
 * The pictures ChatGPT drew: its generated-image gallery ("Generated image 1").
 * Attached references show in our own turn as "User attachment" and are not
 * among them. Both come as blob: URLs, readable only inside the tab.
 */
function pictures(page: Page): Promise<Pic[]> {
  return page.evaluate(() => {
    // Only the last exchange of this chat: the picture answering our message.
    const turns = document.querySelectorAll('[data-turn-key]');
    const scope: ParentNode = turns.length ? turns[turns.length - 1] : document;
    return [...scope.querySelectorAll<HTMLImageElement>('[data-testid="generated-image-gallery"] img, img[alt^="Generated image"]')]
      .filter((img) => img.alt !== 'User attachment' && img.complete && img.naturalWidth >= 256)
      .map((img) => ({
        src: img.currentSrc || img.src,
        width: img.naturalWidth,
        state: img.closest('[data-talvt-turn-state]')?.getAttribute('data-talvt-turn-state') ?? null,
      }));
  });
}

/**
 * Fingerprints of every picture already handed back, and of what we attach.
 * A new drawing is never byte-identical to either; one that is was read off
 * the wrong chat (seen: a shot came back as the previous shot's picture, just
 * after that shot's tab closed), and is passed over.
 */
const delivered = new Set<string>();
const fingerprint = (data: Buffer) => createHash('sha1').update(data).digest('hex');

/** ChatGPT's last answer, as text. */
async function lastReply(page: Page): Promise<string> {
  const text = await page
    .locator('main')
    .first()
    .innerText()
    .catch(() => '');
  const parts = text.split(/ChatGPT said:/);
  const reply = parts.length > 1 ? parts[parts.length - 1].replace(/ChatGPT can make mistakes[\s\S]*$/, '').trim() : '';
  // Button labels under a picture that is still coming ("Edit") are not an answer.
  return reply.replace(/^((Edit|Share|Copy|Retry|Regenerate)\s*)+$/i, '').trim();
}

async function readImage(page: Page, src: string): Promise<{ data: Buffer; ext: string }> {
  const out = await page.evaluate(async (url) => {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`download ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    const bytes = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { b64: btoa(s), type };
  }, src);
  const ext = /webp/.test(out.type) ? 'webp' : /jpe?g/.test(out.type) ? 'jpg' : 'png';
  return { data: Buffer.from(out.b64, 'base64'), ext };
}

const NOT_SIGNED_IN = 'ChatGPT is not signed in.';
/** ChatGPT's answer when the plan's image allowance is used up for now. */
const AT_LIMIT = /\b(limit|limits)\b.*\b(image|generat|reached|hit|try again|resets?)\b|\b(reached|hit)\b.*\blimit\b|try again (after|later|in \d)/i;

/**
 * The ChatGPT accounts in the order an image should try them: not waiting on a
 * limit first, the first account on a tie. One checked and found signed out is
 * left out, unless it is the only one.
 */
async function chatgptOrder(): Promise<BrowserAccount[]> {
  // Off, signed-out and resting accounts (lib/accounts/health.ts) are left out.
  const list = await orderOrWait('ChatGPT', await knownAccounts('chatgpt'), (x) => `browser:${x.account}`);
  const usable = list.filter(({ known }) => known?.signedIn !== false);
  const pool = usable.length ? usable : list.slice(0, 1);
  const ranked = pool
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => Number(Boolean(a.known?.blocked)) - Number(Boolean(b.known?.blocked)) || a.i - b.i)
    .map((x) => x.account);
  // The user's order on the Accounts page, when set to Manual (lib/accounts/priority.ts).
  return applyPriority('browser:chatgpt', ranked, (a) => `browser:${a}`);
}

/**
 * One image on one of the ChatGPT accounts: a free one first, else wait for
 * the best. An account that is signed out or at its image limit passes the
 * image to the next account; a refusal of the prompt is not passed on.
 */
export async function chatgptImage(args: { prompt: string; aspectRatio: string; referenceFiles: string[] }, signal?: AbortSignal): Promise<ChatGPTResult> {
  const order = await chatgptOrder();
  const tried = new Set<BrowserAccount>();
  let last: unknown = null;
  for (const wait of [false, true]) {
    for (const account of order) {
      if (tried.has(account) || (!wait && order.length > 1 && busyHere(account))) continue;
      try {
        const out = await imageOn(account, args, signal, wait || order.length === 1 ? undefined : 0);
        await rememberBlocked(account, null).catch(() => {});
        noteSuccess(`browser:${account}`);
        clearNeedsLogin(`browser:${account}`);
        return out;
      } catch (err) {
        if (err instanceof BrowserBusy) continue;
        tried.add(account);
        const message = err instanceof Error ? err.message : String(err);
        const signedOut = message.startsWith(NOT_SIGNED_IN);
        const atLimit = !signedOut && message.startsWith('ChatGPT answered without an image') && AT_LIMIT.test(message);
        const id = `browser:${account}`;
        if (signedOut) {
          await rememberAccount(account, false, null).catch(() => {});
          markNeedsLogin(id, `${accountInfo(account).name} is not signed in.`);
        }
        const needsYou = isNeedsYou(message);
        // The person has to answer something in its window (shown by the job): the others work meanwhile.
        if (needsYou) noteFailure(id, { kind: 'quota', reason: NEEDS_YOU_REASON });
        if (atLimit) {
          await rememberBlocked(account, `${accountInfo(account).name} is at its image limit: ${message.slice(34, 200)}`).catch(() => {});
          // The refusal comes before any drawing (nothing used): the account rests
          // until the time ChatGPT names, else half an hour. A limit the account
          // was not known to be near counts as a strike too.
          if (!restNow(id)) noteStrike(id, 'image limit');
          const resetAt = parseResetAt(message);
          noteFailure(id, resetAt ? { kind: 'rate', reason: 'image limit', resetAt } : { kind: 'quota', reason: 'image limit' });
        }
        if (signal?.aborted || !(signedOut || atLimit || needsYou)) throw err;
        last = err;
        if (order.some((a) => !tried.has(a))) {
          console.warn(`[chatgpt] ${accountInfo(account).name}: ${message.slice(0, 120)} — trying the next account`);
          logSwitch(`browser:${account}`, message.slice(0, 160));
        }
      }
    }
  }
  throw last ?? new Error('ChatGPT: no account is usable. Open Accounts and connect one.');
}

function imageOn(
  account: BrowserAccount,
  args: { prompt: string; aspectRatio: string; referenceFiles: string[] },
  signal: AbortSignal | undefined,
  waitMs: number | undefined,
): Promise<ChatGPTResult> {
  return exclusive(
    account,
    async () => {
      if (signal?.aborted) throw new Error('Cancelled by user');
      const { browser, context } = await attach(account);
      // A tab of its own, closed afterwards: the chat stays in the history (or
      // not, when temporary) and the user's own tab is left as it was.
      const page = await backgroundTab(browser, context);
      // Left open when it shows a sign-in or a check the person has to answer.
      let keep = false;
      let sent = false;
      try {
        // An upload now and then never finishes (seen once, a 4MB PNG that took
        // ~4s on other tries): the chat is opened afresh and the images attached
        // again, once, before the shot is given up.
        let composer!: Locator;
        for (let attempt = 1; ; attempt++) {
          await page.goto(TEMPORARY ? `${HOME}?temporary-chat=true` : HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 });
          await dismissNotices(page);
          // Under Cloudflare's check the session cannot be read: that is not a sign-out.
          const what = await lastingCheck(page);
          if (what) throw new Error(needsYouMessage(account, what));
          if (!(await signedIn(page))) throw new Error(`${NOT_SIGNED_IN} Open Accounts and connect ${accountInfo(account).name}.`);
          composer = await firstVisible(page, COMPOSER);
          if (!args.referenceFiles.length) break;
          await (await attachInput(page)).setInputFiles(args.referenceFiles);
          try {
            await uploadsDone(page, composer, args.referenceFiles.length);
            break;
          } catch (err) {
            if (attempt >= 2) throw err;
            console.warn('[chatgpt] reference upload stalled; opening a new chat and attaching again');
          }
        }

        // The composer keeps an unsent draft between visits.
        await composer.click();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.press('Backspace');
        await page.keyboard.insertText(message(args.prompt, args.aspectRatio, args.referenceFiles.length));
        const send = await firstVisible(page, SEND);
        for (let i = 0; i < 120 && (await send.isDisabled().catch(() => false)); i++) await page.waitForTimeout(500);
        const before = new Set((await pictures(page)).map((p) => p.src));
        const attached = new Set(await Promise.all(args.referenceFiles.map(async (f) => fingerprint(await readFile(f)))));
        await send.click();
        sent = true;
        // The message is sent: counted for the account's pace (lib/accounts/pacing.ts).
        noteStart(`browser:${account}`);
        const sentAt = Date.now();

        // Done when ChatGPT has stopped writing and the newest picture has stopped changing.
        const deadline = Date.now() + TIMEOUT_MS;
        let candidate: Pic | null = null;
        let steady = 0;
        while (Date.now() < deadline) {
          await sleep(POLL_MS, signal);
          const writing = await page
            .locator(STOP)
            .first()
            .isVisible()
            .catch(() => false);
          const fresh = (await pictures(page)).filter((p) => !before.has(p.src));
          const best = fresh.sort((a, b) => b.width - a.width)[0] ?? null;
          steady = best && candidate && best.src === candidate.src ? steady + 1 : 0;
          candidate = best;
          if (!writing && candidate && (candidate.state === 'complete' ? steady >= 0 : steady >= 1)) {
            const image = await readImage(page, candidate.src);
            const print = fingerprint(image.data);
            if (!delivered.has(print) && !attached.has(print)) {
              delivered.add(print);
              return image;
            }
            console.warn('[chatgpt] passed over a picture that is not this chat’s new drawing (same bytes as an earlier result or a reference)');
            before.add(candidate.src);
            candidate = null;
          }
          // Finished writing with no picture: a refusal, a question, or a usage limit.
          if (!writing && !candidate && Date.now() - sentAt > 20_000) {
            // Drawing can run without the Stop button: only ChatGPT's own turn
            // marked complete (or, where turns are not marked, a long quiet) is a
            // text answer. Our message's turn is marked complete too, at once —
            // reading that one failed a shot whose picture was still coming.
            const state = await page
              .evaluate(() => {
                const answers = [...document.querySelectorAll('[data-talvt-turn-state]')].filter(
                  (t) => !t.querySelector('[data-chatgpt-search-unit-key$=":user"], [data-message-author-role="user"]'),
                );
                return answers.length ? answers[answers.length - 1].getAttribute('data-talvt-turn-state') : 'none';
              })
              .catch(() => null);
            if (state === 'none') continue; // no answer on the page yet
            if (state ? state !== 'complete' : Date.now() - sentAt < 90_000) continue;
            const reply = await lastReply(page);
            if (reply) throw new Error(`ChatGPT answered without an image: ${reply.slice(0, 300)}`);
          }
        }
        throw new Error(`ChatGPT: no image after ${Math.round(TIMEOUT_MS / 1000)}s.`);
      } catch (err) {
        if (signal?.aborted) throw err;
        const signedOut = err instanceof Error && err.message.startsWith(NOT_SIGNED_IN);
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
