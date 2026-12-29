import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { accountInfo, attach, backgroundTab, BrowserBusy, busyHere, closeChromeNow, exclusive, profileDir, revealWindows, shared, slotsHere, type BrowserAccount } from './chrome';
import { askPerson, lastingCheck, needsYouMessage, isNeedsYou, showTab } from './needsYou';
import { clearFlags, knownAccounts, knownAllSync, rememberAccount, rememberBlocked, rememberCredits, rememberFlag, rememberVideoLengths } from './known';
import { AllAccountsResting, blockedReason, WAIT_FOR_PACE_MS, WAIT_FOR_REST_MS, clearNeedsLogin, health, restNow, markNeedsLogin, noteFailure, noteStart, noteSuccess, NEEDS_YOU_REASON, orderOrWait } from '../accounts/health';

/**
 * How long an account Flow flagged for unusual activity ("We noticed some
 * unusual activity") is left alone, by how many flags in a row: 5 minutes,
 * then 10, then 30 each time after (the owner's rule, 2026-11-16 — Flow's own
 * advice is to wait a few minutes, restart Chrome and not resend at once). A
 * job that gets through starts the count again (known.ts clearFlags).
 */
const FLAGGED_REST_MIN = [5, 10, 30];
const flaggedRestMs = (count: number) => FLAGGED_REST_MIN[Math.min(count, FLAGGED_REST_MIN.length) - 1] * 60_000;
import { applyPriority } from '../accounts/priority';
import { atOnce } from '../accounts/atOnce';
import { logSwitch } from '../accounts/events';
import { afterStart, FlowStuck, openUnlessOver, startsOn, untilGivenUp, withinLimit } from './flowStuck';
import { account as apiAccount, currentImageModel, generateImage, isBusy, startVideo, uploadImage, videoCost, videoState, type Media } from './flowApi';

/**
 * How jobs reach Flow: by its own calls from the Flow tab (flowApi.ts, the
 * default since 2026-11-17, the way G-Labs Studio works), or by clicking its
 * page ("ui"). No fallback from one to the other (owner's choice): FLOW_MODE=ui
 * is for scripts that need the page's own requests (scripts/qc-arena/dry-flow.ts).
 */
const apiMode = () => process.env.FLOW_MODE !== 'ui';
/** Jobs at once per account by API (owner's choice 2026-11-17, as G-Labs: 5). */
/** Clips at once per account by API: Settings › Pacing (lib/accounts/atOnce.ts), read on each use. */
const flowSlots = () => atOnce('flowSlots');
/** Seconds between a clip's status checks (Flow's page checks every 5). */
const API_POLL_MS = 5000;
/** A "too many jobs at once" refusal is sent again after this, up to this many times. */
const BUSY_WAIT_MS = 30_000;
const BUSY_TRIES = 6;

/** Which account a work page belongs to, so the moment Start is clicked counts for that account's pace. */
const pageAccount = new WeakMap<Page, BrowserAccount>();

/**
 * Google Flow, driven in the user's own signed-in Chrome (see chrome.ts).
 *
 * Everything happens in one project of its own ("Creative Tool"), created on
 * first use and remembered next to the profile, so the user's projects are
 * left alone. Each job sets the composer from scratch — Flow keeps the last
 * settings (image/video, model, aspect, count) between projects and visits:
 *
 *   Agent mode off      the agent asks before generating; we want one shot
 *   Image | Video       video in Frames mode: start frame, optional end frame
 *   aspect, model, x1   one result per job; a person would not spend on four
 *
 * then attaches the frames or reference images, types the prompt, starts, and
 * waits for a tile the project did not have before. The tile's own image or
 * video URL is the original file ("1K Original size" in Flow's download menu).
 *
 * Learnt from the live page (Oct 2026), and will need care when Flow changes:
 *   - the settings popover and menus are Angular CDK overlays; Escape does not
 *     close them, a click on their backdrop does;
 *   - Veo 3.1 models make 8s clips only; Omni takes 4/6/8/10s;
 *   - an uploaded file is listed in the picker under its file name, so frames
 *     are uploaded under a name derived from their content and found again by
 *     that name instead of being uploaded twice.
 */

/**
 * Nano Banana 3 since 2026-12-16: Nano Banana Pro left Flow (refused on every
 * account); a FLOW_IMAGE_MODEL still naming it draws with Nano Banana 3.
 */
export const FLOW_IMAGE_MODEL = currentImageModel(process.env.FLOW_IMAGE_MODEL || 'Nano Banana 3');
/**
 * Omni 1.2 Flash since 2026-11-17: Veo 3.1 Fast / Quality and Omni 1.1 leave
 * Flow on Dec 5 (its model menu says so), and on three real shots (start + end
 * frame) Omni 1.2 kept to the prompt's timing ("in the first second …") and
 * reached the end frame where Veo 3.1 Lite lagged by 1–2 s; Fast jumped in one.
 * 24 credits per 8 s on Pro (Lite 10, Fast 20).
 */
export const FLOW_VIDEO_MODEL = process.env.FLOW_VIDEO_MODEL || 'Omni 1.2 Flash';
/** The start of the error when Flow waits for the account holder (a notice only they can answer). */
export const FLOW_NEEDS_CONSENT = 'Flow: waiting for you to confirm a notice in the Flow window.';
export const FLOW_OUT_OF_CREDITS = 'Flow: out of credits (0 Flow credits, 0 AI credits).';
/**
 * The start of the error when the account has credits, but fewer than this job
 * costs: Flow swaps its Start button for an orange "Insufficient credits
 * warning" (seen 2026-11-17 on a start + end frame clip). Another account can
 * do the job; this one may still do cheaper ones.
 */
export const FLOW_LOW_CREDITS = 'Flow: not enough credits left for this job.';
/** The start of the error when the account's Chrome is signed out of Google. */
export const FLOW_NOT_SIGNED_IN = 'Google Flow is not signed in.';
const IMAGE_TIMEOUT_MS = Number(process.env.FLOW_IMAGE_TIMEOUT_MS ?? 4 * 60 * 1000);
const VIDEO_TIMEOUT_MS = Number(process.env.FLOW_VIDEO_TIMEOUT_MS ?? 12 * 60 * 1000);
/** A whole job, uploads, waiting and download included: past this it is given up (flowStuck.ts). Its own steps end well before. */
const JOB_LIMIT_MS = Math.max(IMAGE_TIMEOUT_MS, VIDEO_TIMEOUT_MS) + 12 * 60 * 1000;
const HOME = 'https://flow.google.com/';

/**
 * A Flow address shown in English (?hl=en), whatever the Google account's
 * language: every step here reads Flow's English labels, and a Vietnamese
 * account ("Dự án mới") could not be driven until its owner changed the
 * account language (tested 2026-11-16 on flow-2: ?hl=en → lang "en").
 */
export function flowEnglish(url: string): string {
  const u = new URL(url);
  u.searchParams.set('hl', 'en');
  return u.toString();
}

/** The page is in English (Flow sets <html lang>). */
const inEnglish = (page: Page) => withinLimit(page.evaluate(() => document.documentElement.lang.toLowerCase().startsWith('en')), 30_000, 'reading the page').catch(() => true);
const PROJECT_NAME = 'Creative Tool';
const POLL_MS = 3000;

/** Clip lengths per video model family. */
export function flowVideoLengths(model: string = FLOW_VIDEO_MODEL): number[] {
  return /veo/i.test(model) ? [8] : [4, 6, 8, 10];
}

export interface FlowResult {
  data: Buffer;
  ext: string;
  /** Video only: the length Flow made. */
  durationS?: number;
}

/**
 * Text ending in `text`: Flow puts an icon name before each label, unspaced
 * ("crop_9_169:16"), and some labels end in whitespace (" Start ").
 */
const exactly = (text: string) => new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled by user'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled by user'))), { once: true });
  });
}

// ── The project ─────────────────────────────────────────────────────────────

/** Each account has its own project (a project belongs to the Google account that made it). */
const projectFile = (account: BrowserAccount) =>
  path.join(path.dirname(profileDir('flow')), account === 'flow' ? 'flow-project.json' : `${account}-project.json`);

async function savedProjectUrl(account: BrowserAccount): Promise<string | null> {
  if (account === 'flow' && process.env.FLOW_PROJECT_URL) return process.env.FLOW_PROJECT_URL;
  try {
    return (JSON.parse(await readFile(projectFile(account), 'utf8')) as { url?: string }).url ?? null;
  } catch {
    return null;
  }
}

const OFF_FLOW = /accounts\.google\.com|\/about/;

/**
 * Signed out: the page stays on Flow's /about or Google's sign-in for 4
 * seconds. A signed-in visit can pass through accounts.google.com for a moment
 * (Google renewing the session); read at once, that marked the account signed
 * out and left it out of jobs.
 */
async function staysOffFlow(page: Page): Promise<boolean> {
  let offSince = 0;
  for (const until = Date.now() + 15_000; Date.now() < until; ) {
    if (OFF_FLOW.test(page.url())) {
      offSince ||= Date.now();
      if (Date.now() - offSince >= 4000) return true;
    } else {
      offSince = 0;
      if (
        await page
          .locator('button:has-text("New project")')
          .isVisible()
          .catch(() => false)
      )
        return false;
    }
    await page.waitForTimeout(500);
  }
  return OFF_FLOW.test(page.url());
}

/** Open the tool's project, creating it the first time (or when it was deleted). */
/** openProject; when it fails because the page asks for a person (a captcha, a notice), the error says that instead. */
async function openProjectOrAsk(page: Page, account: BrowserAccount): Promise<void> {
  try {
    await openProject(page, account);
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.startsWith(FLOW_NEEDS_CONSENT) || message.startsWith(FLOW_NOT_SIGNED_IN)) throw err;
    const what = await lastingCheck(page);
    throw what ? new Error(needsYouMessage(account, what)) : err;
  }
}

async function openProject(page: Page, account: BrowserAccount): Promise<void> {
  const saved = await savedProjectUrl(account);
  if (saved) {
    // The worker's tab is reused; one opened in the account's own language is loaded again in English.
    if (!page.url().startsWith(saved) || !(await inEnglish(page))) await page.goto(flowEnglish(saved), { waitUntil: 'domcontentloaded' });
    // A deleted project sends you home.
    if (
      await page
        .locator('.ProseMirror[contenteditable=true]')
        .waitFor({ timeout: 20_000 })
        .then(
          () => true,
          () => false,
        )
    ) {
      return;
    }
  }
  await page.goto(flowEnglish(HOME), { waitUntil: 'domcontentloaded' });
  if (await staysOffFlow(page)) {
    throw new Error(`${FLOW_NOT_SIGNED_IN} Open Accounts and connect ${accountInfo(account).name}.`);
  }
  const create = page.locator('button:has-text("New project")');
  if (!(await create.waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
    // Every step here reads Flow's English labels: an account in another language
    // (a Vietnamese one showed "Dự án mới") cannot be driven. Neither can a first-visit
    // welcome card, which waits for its owner (never answered for them).
    const name = accountInfo(account).name;
    if (await page.locator('[role=dialog], mat-dialog-container').filter({ has: page.locator('input[type=checkbox], mat-checkbox') }).first().isVisible().catch(() => false))
      throw new Error(`${FLOW_NEEDS_CONSENT} ${name}'s Flow window shows a first-visit welcome card. Open it, answer it yourself, then retry.`);
    if (!(await page.getByText(/New project|Get started|Sign out/).first().isVisible().catch(() => false)))
      throw new Error(`${FLOW_NEEDS_CONSENT} ${name}'s Flow is not in English even with ?hl=en. Set that Google account's language to English (myaccount.google.com › Personal info › Language), then retry.`);
  }
  await create.click({ timeout: 20_000 });
  await page.waitForURL(/\/project\//, { timeout: 30_000 });
  const url = page.url().split('?')[0];
  const title = page.locator('input[aria-label="Editable text"]').first();
  await title.click().catch(() => {});
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(PROJECT_NAME);
  await page.keyboard.press('Enter');
  await mkdir(path.dirname(projectFile(account)), { recursive: true });
  await writeFile(projectFile(account), JSON.stringify({ url }));
  await page.locator('.ProseMirror[contenteditable=true]').waitFor({ timeout: 20_000 });
}

/** The tab the worker uses: the one already on the project, or a new one. */
async function workPage(account: BrowserAccount): Promise<{ page: Page; detach: () => Promise<void> }> {
  const { browser, context } = await attach(account);
  const saved = await savedProjectUrl(account);
  const page = (saved && context.pages().find((p) => p.url().startsWith(saved))) || (await backgroundTab(browser, context));
  return { page, detach: () => browser.close().catch(() => {}) };
}

// ── The composer ────────────────────────────────────────────────────────────

/** Close menus and popovers (Escape does not: their backdrop does). */
async function closeOverlays(page: Page): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const backdrop = page.locator('.cdk-overlay-backdrop-showing').last();
    if (!(await backdrop.count())) return;
    // Most close on a backdrop click; the Tile grid settings menu kept its
    // backdrop up and blocked the next click, so Escape every other try.
    if (i % 2) await page.keyboard.press('Escape').catch(() => {});
    else await backdrop.click({ position: { x: 4, y: 4 }, force: true }).catch(() => {});
    await page.waitForTimeout(400);
  }
  if (await page.locator('.cdk-overlay-backdrop-showing').count()) console.warn('[flow] a menu would not close');
}

/** Notices that sit over the page: what's new, onboarding tips. */
async function dismissNotices(page: Page): Promise<void> {
  for (const sel of ['button:has-text("Get started")', 'button[aria-label="Got it, dismiss onboarding message"]']) {
    const b = page.locator(sel).first();
    if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
  }
}

async function agentOff(page: Page): Promise<void> {
  // A new project can open with Flow's assistant panel ("Getting Started with
  // Flow") in place of the composer: the only Agent chip then is a hidden copy
  // that reads off, and the job failed on a missing "Settings trigger" (flow-2,
  // 2026-11-16). The panel is closed (its X, beside "Start new session") first.
  const chip = page.locator('button.agent-mode-chip:visible').first();
  if (!(await chip.count())) {
    const close = page
      .locator('button[aria-label="Start new session"]:visible')
      .first()
      .locator('xpath=ancestor::*[.//button[@aria-label="Close"]][1]//button[@aria-label="Close"]')
      .first();
    if (await close.isVisible().catch(() => false)) {
      await close.click().catch(() => {});
      await page.waitForTimeout(1000);
    }
    await chip.waitFor({ timeout: 5000 }).catch(() => {});
  }
  for (let i = 0; i < 3; i++) {
    if ((await chip.getAttribute('aria-pressed').catch(() => 'false')) !== 'true') return;
    await chip.click();
    await page.waitForTimeout(600);
  }
  throw new Error('Flow: could not turn Agent mode off.');
}

/** Empty the prompt and the frame/ingredient slots left by the last job. */
async function clearComposer(page: Page): Promise<void> {
  const clear = page.locator('button[aria-label="Clear prompt"]').first();
  if (await clear.isVisible().catch(() => false)) {
    await clear.click();
    await page.waitForTimeout(400);
  }
}

/**
 * The composer's Settings button. Flow keeps a hidden copy in the page and
 * hides the real one while the composer is collapsed: clicking "the" button
 * waited 30s on the hidden one and failed the job (shots 1 and 5 of the white
 * Valenzuela clone). The visible one, after opening the composer if needed.
 */
async function settingsTrigger(page: Page): Promise<Locator> {
  const visible = page.locator('button[aria-label="Settings trigger"]:visible').first();
  if (await visible.count()) return visible;
  await page
    .locator('.ProseMirror[contenteditable=true]')
    .first()
    .click({ timeout: 5000 })
    .catch(() => {});
  await visible.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  return visible;
}

async function openSettings(page: Page): Promise<Locator> {
  const pop = page.locator('.cdk-overlay-container');
  const family = pop.locator('button[aria-label="Select model family"]');
  if (!(await family.isVisible().catch(() => false))) {
    await closeOverlays(page);
    await (await settingsTrigger(page)).click();
  }
  await family.waitFor({ timeout: 8000 });
  return pop;
}

/** The settings popover has no backdrop: its trigger toggles it. */
async function closeSettings(page: Page): Promise<void> {
  await closeOverlays(page); // the model menu, if open
  const family = page.locator('.cdk-overlay-container button[aria-label="Select model family"]');
  for (let i = 0; i < 3 && (await family.isVisible().catch(() => false)); i++) {
    await (await settingsTrigger(page)).click();
    await page.waitForTimeout(500);
  }
  if (await family.isVisible().catch(() => false)) throw new Error('Flow: the settings popover did not close.');
}

async function pickRadio(pop: Locator, text: string, what: string): Promise<void> {
  const radio = pop
    .locator('[role=radio]')
    .filter({ hasText: exactly(text) })
    .first();
  // Options for a mode appear a moment after the mode is picked.
  if (
    !(await radio.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false,
    ))
  )
    throw new Error(`Flow: no "${text}" ${what} option in this mode.`);
  if ((await radio.getAttribute('aria-checked')) !== 'true') await radio.click();
}

/** A model menu item: the name at the end, or followed by a "Leaving <date>" note. */
function modelItem(model: string): RegExp {
  const name = model.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
  return new RegExp(`${name}(\\s+Leaving\\b[\\s\\S]*)?\\s*$`);
}

async function pickModel(page: Page, pop: Locator, model: string): Promise<void> {
  const family = pop.locator('button[aria-label="Select model family"]');
  if ((await family.innerText()).includes(model)) return;
  await family.click();
  const item = page
    .locator('[role=menuitem]')
    // A model on its way out carries a note under its name ("Veo 3.1 - Fast" + "Leaving Dec 5", seen 2026-11-16).
    .filter({ hasText: modelItem(model) })
    .first();
  if (
    !(await item.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false,
    ))
  ) {
    const offered = (await page.locator('[role=menuitem]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    throw new Error(`Flow has no model "${model}". Offered: ${offered.join(', ')}.`);
  }
  await item.click();
  await page.waitForTimeout(300);
}

/**
 * An image's aspect. Since December 2026 image mode shows it as a menu button
 * ("Aspect ratio: 9:16" → items "9:16 Stories", "1:1 Profile", …); video mode
 * still has radios. Takes the radio when there is one.
 */
async function pickImageAspect(page: Page, pop: Locator, aspect: string): Promise<void> {
  const radio = pop.locator('[role=radio]').filter({ hasText: exactly(aspect) }).first();
  if (await radio.isVisible().catch(() => false)) return pickRadio(pop, aspect, 'aspect');
  const button = pop.locator('button[aria-label^="Aspect ratio"]').first();
  if (!(await button.isVisible().catch(() => false))) throw new Error(`Flow: no aspect option in image mode (looked for "${aspect}").`);
  if ((await button.getAttribute('aria-label'))?.endsWith(` ${aspect}`)) return;
  await button.click();
  const item = page.locator('[role=menuitemradio]').filter({ hasText: new RegExp(`^\\s*${aspect.replace(':', '\\:')}\\b`) }).first();
  if (!(await item.waitFor({ timeout: 4000 }).then(() => true, () => false))) throw new Error(`Flow: no "${aspect}" aspect in the image aspect menu.`);
  await item.click();
}

/** Nano Banana 3's quality and size, as the API path sends them (flowApi.ts IMAGE_QUALITY / IMAGE_SIZE); absent on other models. */
async function pickImageQuality(pop: Locator): Promise<void> {
  for (const text of ['Medium', '1k']) {
    const radio = pop.locator('[role=radio]').filter({ hasText: exactly(text) }).first();
    if ((await radio.isVisible().catch(() => false)) && (await radio.getAttribute('aria-checked')) !== 'true') await radio.click();
  }
}

/** Flow's aspect options for each mode, nearest to what the run renders. */
function flowAspect(aspect: string, video: boolean): string {
  if (video) return aspect === '16:9' ? '16:9' : '9:16';
  return ['16:9', '4:3', '1:1', '3:4', '9:16'].includes(aspect) ? aspect : '9:16';
}

// ── Images in and out ───────────────────────────────────────────────────────

/** A local copy of `file` named by its content: the name Flow will list it under. */
async function uploadName(file: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  const bytes = await readFile(file);
  const ext = path.extname(file) || '.png';
  const name = `ct-${createHash('sha1').update(bytes).digest('hex').slice(0, 16)}${ext}`;
  const dir = path.join(os.tmpdir(), 'creative-tool-flow');
  await mkdir(dir, { recursive: true });
  const copy = path.join(dir, name);
  await copyFile(file, copy);
  return copy;
}

/**
 * Put an image into a slot: `opener` opens Flow's picker ("Select a frame
 * image" / ingredients), where the image is found by name or uploaded, then
 * added to the prompt.
 */
async function addImage(page: Page, opener: Locator, file: string): Promise<void> {
  const copy = await uploadName(file);
  const name = path.basename(copy);
  await opener.click();
  const upload = page.locator('button:has-text("Upload media")').first();
  await upload.waitFor({ timeout: 8000 });

  const search = page.locator('input[aria-label="Search assets"]').first();
  if (await search.isVisible().catch(() => false)) {
    await search.fill(name);
    await page.waitForTimeout(800);
  }
  let option = page.locator('[role=option]').filter({ hasText: name }).first();
  if (!(await option.isVisible().catch(() => false))) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), upload.click()]);
    await chooser.setFiles(copy);
    option = page.locator('[role=option]').filter({ hasText: name }).first();
    // Flow can stop an upload to ask the account holder to confirm they have
    // the rights to the image. That is theirs to confirm, not the tool's.
    const rights = page.getByText('Rights to use this image').first();
    for (const until = Date.now() + 60_000; ;) {
      if (await option.isVisible().catch(() => false)) break;
      if (await rights.isVisible().catch(() => false)) {
        throw new Error(`${FLOW_NEEDS_CONSENT} Open the Flow window, read the "Rights to use this image" notice and answer it yourself, then retry.`);
      }
      if (Date.now() > until) throw new Error('Flow: the uploaded image did not appear in the picker.');
      await page.waitForTimeout(700);
    }
  }
  await option.click();
  // The frame picker previews the choice and asks for "Add to prompt" (kept
  // disabled while an upload is processed); the ingredients picker adds it on
  // the click and closes by itself, flashing that button on the way out.
  const add = page.locator('button:has-text("Add to prompt")').first();
  for (const until = Date.now() + 60_000; Date.now() < until;) {
    await page.waitForTimeout(700);
    if (!(await upload.isVisible().catch(() => false))) break;
    if ((await add.isVisible().catch(() => false)) && (await add.isEnabled().catch(() => false))) {
      await add.click({ timeout: 3000 }).catch(() => {});
    }
  }
  if (await upload.isVisible().catch(() => false)) throw new Error('Flow: the image picker did not take the image.');
  // The chip is busy while Flow takes the image in.
  await page
    .locator('button[aria-busy="true"]')
    .first()
    .waitFor({ state: 'detached', timeout: 60_000 })
    .catch(() => {});
}

interface Tile {
  /** Position in the grid (newest first), to hover it. */
  index: number;
  title: string;
  id: string | null;
  /** The image's URL; for a video, its URL once the tile has been hovered. */
  src: string | null;
  kind: 'image' | 'video' | null;
  /** Made by a prompt (it has "Reuse prompt"), not an upload. */
  generated: boolean;
  /** Flow marked it failed (flow-error-tile). */
  failed: boolean;
  /** Still being made (flow-pending-tile). */
  pending: boolean;
  /** It was in the grid before this job pressed Start (markBefore). */
  before: boolean;
  /** The job that claimed it as its own (claim). */
  job: string | null;
  text: string;
}

/**
 * The project's tiles. An image tile carries data-media-id; a video tile shows
 * only a thumbnail (flow-content.google/image/<id>) and loads its <video>
 * (…/video/<id>, signed separately) when hovered, so its id is read off the
 * thumbnail. A tile still being made, or failed, has no id at all.
 */
function readTiles(page: Page): Promise<Tile[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('flow-grid-tile-container')].map((tile, index) => {
      const media = tile.querySelector('[data-media-id]') as HTMLElement | null;
      const video = tile.querySelector('video') as HTMLVideoElement | null;
      // Media came from flow-content…; since October 2026 from flow.google.com/asb/….
      const img = tile.querySelector('img[src*="flow-content"], img[src*="/asb/"]') as HTMLImageElement | null;
      const isVideo = Boolean(tile.querySelector('flow-video-tile'));
      const fromUrl = img?.src.match(/\/(?:image|video)\/([0-9a-f-]{36})/)?.[1] ?? null;
      return {
        index,
        title: tile.getAttribute('aria-label') ?? '',
        id: media?.getAttribute('data-media-id') ?? fromUrl,
        src: isVideo ? video?.currentSrc || video?.src || null : (img?.src ?? null),
        kind: isVideo ? ('video' as const) : img ? ('image' as const) : null,
        generated: Boolean(tile.querySelector('button[aria-label="Reuse prompt"]')),
        failed: Boolean(tile.querySelector('flow-error-tile')),
        pending: Boolean(tile.querySelector('flow-pending-tile')),
        before: tile.hasAttribute('data-ct-before'),
        job: tile.getAttribute('data-ct-job'),
        text: (tile as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      };
    }),
  );
}

/** Mark every tile now in the grid, just before Start, as not this job's. */
function markBefore(page: Page): Promise<void> {
  return page.evaluate(() => document.querySelectorAll('flow-grid-tile-container').forEach((t) => t.setAttribute('data-ct-before', '')));
}

/** Mark the tile at `index` as this job's own. */
function claim(page: Page, index: number, job: string): Promise<void> {
  return page.evaluate(([i, j]) => document.querySelectorAll('flow-grid-tile-container')[i as number]?.setAttribute('data-ct-job', j as string), [
    index,
    job,
  ] as const);
}

/** Hover a finished video tile until it loads its <video>, and return the URL. */
async function videoUrl(page: Page, index: number): Promise<string> {
  const tile = page.locator('flow-grid-tile-container').nth(index);
  await tile.hover();
  const video = tile.locator('video[src*="flow-content"], video[src*="/asb/"]').first();
  await video.waitFor({ state: 'attached', timeout: 20_000 });
  const src = await video.getAttribute('src');
  await page.mouse.move(2, 2).catch(() => {});
  if (!src) throw new Error('Flow: the finished video has no URL.');
  return src;
}

const PROGRESS = /\d+\s*%/;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Wait for the tile this job made, and download its file.
 *
 * Other tiles are in the grid meanwhile: uploads (no "Reuse prompt"), failed
 * tiles of earlier jobs, clips of earlier jobs still being made — and Flow
 * names tiles after the prompt, so a retry of a shot has the same title as the
 * try before it. Titles identify nothing. Instead every tile is marked in the
 * page just before Start (markBefore), and this job's tile is the newest one
 * without that mark (Flow puts the newest first), marked as the job's own
 * (claim) and followed to its result or to Flow's failure tile. Should Flow
 * redraw the grid and drop the marks, a tile with a media id known from before
 * is still never taken, and the newest unknown tile is claimed again.
 */
async function waitForResult(
  page: Page,
  prompt: string,
  start: { job: string; ids: Set<string>; srcs?: Set<string>; at?: number },
  want: 'image' | 'video',
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ data: Buffer; ext: string }> {
  const head = squash(prompt).slice(0, 40);
  const status = (text: string) => {
    const at = head ? text.indexOf(head) : -1;
    return (at < 0 ? text : text.slice(0, at) + text.slice(at + squash(prompt).length)).trim();
  };
  const deadline = Date.now() + timeoutMs;
  let lastNote = '';
  let title: string | null = null;
  while (Date.now() < deadline) {
    await sleep(POLL_MS, signal);
    const tiles = await readTiles(page).catch(() => [] as Tile[]);
    // Ours: the tile marked as this job's; should a redraw of the grid drop
    // the mark, the newest unmarked tile under the title it had.
    let mine: Tile | undefined = tiles.find((t) => t.job === start.job) ?? (title ? tiles.find((t) => t.title === title && !t.before && !t.job) : undefined);
    if (!mine) {
      // Claimed only while it is being made (or failed at once, at the top):
      // a finished tile is an earlier job's, whatever marks the grid lost.
      mine = tiles.find((t) => t.generated && !t.before && !t.job && !(t.id && start.ids.has(t.id)) && (t.pending || (t.failed && t.index === 0)));
    }
    if (!mine && start.srcs && start.at && Date.now() - start.at > 60_000) {
      // The marks are lost when Flow redraws the grid (a failed tile removed),
      // and a tile that finished meanwhile was never claimed: the worker waited
      // out its 12 minutes while the clip sat finished. After a minute — any
      // clip of ours is in the grid by then — the newest tile, finished, made
      // by a prompt, with media that was not in the grid at Start, is ours:
      // jobs on one window run one at a time.
      const top = tiles[0];
      if (
        top &&
        top.generated &&
        top.kind === want &&
        !top.pending &&
        !top.failed &&
        !top.job &&
        top.src &&
        !start.srcs.has(top.src) &&
        !(top.id && start.ids.has(top.id))
      ) {
        console.warn('[flow] the grid lost its marks; taking the newest finished tile as this job’s');
        mine = top;
      }
    }
    if (!mine) continue;
    if (mine.job !== start.job) await claim(page, mine.index, start.job).catch(() => {});
    title = mine.title || title;
    if (mine.failed)
      throw new Error(
        `Flow: generation failed — ${status(mine.text)
          .replace(/^warning\s*/, '')
          .slice(0, 300)}`,
      );
    // Finished: no longer a pending tile and no progress left. A finished
    // video tile may come without its thumbnail (so without an id); its clip
    // is read by hovering it, which loads the <video>.
    const finished = mine.kind === want && !mine.pending && !PROGRESS.test(status(mine.text));
    if (finished && (want === 'video' || (mine.id && mine.src))) {
      // An image tile shows its …/asb/<token> preview (288×512); "=s0" asks for the full picture,
      // as on the API path (flowApi.ts urlIn).
      const src = want === 'video' ? (mine.src ?? (await videoUrl(page, mine.index))) : mine.src!.replace(/(\/asb\/[^=?#]+)(=[^?#]*)?/, '$1=s0');
      const data = await download(page, src);
      return { data, ext: want === 'video' ? 'mp4' : mediaExt(data) };
    }
    const note = status(mine.text);
    if (note && note !== lastNote) console.log(`[flow] ${note.slice(0, 120)}`);
    lastNote = note;
  }
  throw new Error(`Flow: no ${want} after ${Math.round(timeoutMs / 1000)}s.`);
}

/**
 * Veo makes sound with every clip, and a clip whose sound fails is lost
 * ("Audio generation failed"). The clips are muted under the voiceover at
 * render anyway, so Flow is asked for silent videos (Settings → Return
 * silent videos; the menu was "Tile grid settings" until Flow renamed it,
 * seen 2026-11-16). FLOW_SILENT_VIDEOS=0 leaves the setting alone.
 */
/** The setting is the account's, kept by Flow: once seen on for an account, not opened again. */
const silentConfirmed = new Set<string>();
/** The menu that holds the switch: Flow's current name first, then the old one. */
const SETTINGS_MENU = 'button[aria-label="Settings"], button[aria-label="Tile grid settings"]';
async function silentVideos(page: Page): Promise<void> {
  if (process.env.FLOW_SILENT_VIDEOS === '0' || silentConfirmed.has(pageAccount.get(page) ?? '')) return;
  // A page that will not show it costs a warning, not the clip.
  const menu = page.locator(SETTINGS_MENU).first();
  if (
    !(await menu.click({ timeout: 8000 }).then(
      () => true,
      () => false,
    ))
  ) {
    console.warn('[flow] could not open the Settings menu; clips may come with sound');
    return;
  }
  const toggle = page.locator('button[role=switch][aria-label="Return silent videos toggle"]').first();
  if (
    !(await toggle.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false,
    ))
  ) {
    console.warn('[flow] no "Return silent videos" setting found; clips will have sound');
  } else {
    if ((await toggle.getAttribute('aria-checked')) !== 'true') {
      await toggle.click();
      await page.waitForTimeout(400);
    }
    if ((await toggle.getAttribute('aria-checked')) === 'true') silentConfirmed.add(pageAccount.get(page) ?? '');
  }
  await closeOverlays(page);
  // The menu can stay open without a backdrop for closeOverlays to click, and
  // then covers the Settings button: the first job of every worker failed on
  // "Settings trigger" (twice, shot 1 of the Valenzuela white clone).
  for (let i = 0; i < 3 && (await toggle.isVisible().catch(() => false)); i++) {
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(300);
    if (await toggle.isVisible().catch(() => false)) {
      await page.mouse.click(8, 8).catch(() => {});
      await page.waitForTimeout(400);
    }
  }
  if (await toggle.isVisible().catch(() => false)) console.warn('[flow] the Settings menu would not close');
}

/**
 * Scroll the grid back to the top. Scrolled down, Flow hides its toolbar
 * (Tile grid settings could not be clicked), and the grid only draws the
 * tiles in view — a new tile, always first, may not be on the page at all.
 */
async function scrollToTop(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll('*').forEach((el) => {
        if (el.scrollTop > 0) el.scrollTop = 0;
      });
    })
    .catch(() => {});
  await page.waitForTimeout(300);
}

/** A video (MP4/MOV `ftyp`, WebM) or an image (JPEG, PNG, WebP) — not an HTML page. */
function isMedia(data: Buffer): boolean {
  if (data.length < 12) return false;
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return true;
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) return true;
  if (data[0] === 0xff && data[1] === 0xd8) return true;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
}

/** Flow's media URLs are signed and readable as is; inside the page as a fallback. */
async function download(page: Page, src: string): Promise<Buffer> {
  if (/^https?:/.test(src)) {
    // Without cookies, …/asb/ media now redirects to Google's sign-in page and
    // answers 200 with HTML; that page was saved as the clip. Only media counts.
    const res = await fetch(src, { signal: AbortSignal.timeout(3 * 60_000) }).catch(() => null);
    if (res?.ok) {
      const data = Buffer.from(await res.arrayBuffer());
      if (isMedia(data)) return data;
    }
    // With the browser's cookies, outside the page: an extension in the
    // profile broke fetch() inside it ("Failed to fetch" on …/asb/ media).
    const viaBrowser = await page
      .context()
      .request.get(src)
      .catch(() => null);
    if (viaBrowser?.ok()) {
      const data = Buffer.from(await viaBrowser.body());
      if (isMedia(data)) return data;
    }
  }
  const b64 = await page.evaluate(async (url) => {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`download ${res.status}`);
    if (/text\/html/i.test(res.headers.get('content-type') ?? '')) throw new Error('download answered a web page, not media');
    const bytes = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, src);
  return Buffer.from(b64, 'base64');
}

// ── Jobs ────────────────────────────────────────────────────────────────────

/**
 * The credits the account menu shows ("0 Google Flow credits", "2,500 AI
 * credits" — the AI credits are spent once the plan's run out). Null when the
 * menu could not be read.
 */
export async function readFlowCredits(page: Page): Promise<{ plan: number | null; extra: number | null; resets: string | null } | null> {
  const button = page.locator('button[aria-label="Account details"]').first();
  if (!(await button.isVisible().catch(() => false))) return null;
  await button.click();
  try {
    const plan = page.getByText(/[\d,]+\s+Google Flow credits/).first();
    await plan.waitFor({ timeout: 5000 });
    const num = async (re: RegExp) => {
      const t = await page
        .getByText(re)
        .first()
        .innerText({ timeout: 1500 })
        .catch(() => '');
      const m = t.match(/([\d,]+)/);
      return m ? Number(m[1].replace(/,/g, '')) : null;
    };
    // When the plan's credits come back, if the menu says ("Renews on Nov 3", "Resets in 12 days").
    const resets = await page
      .getByText(/\b(renew|reset|refresh)(s|ed)?\b/i)
      .first()
      .innerText({ timeout: 1000 })
      .then((t) => t.replace(/\s+/g, ' ').trim().slice(0, 80) || null)
      .catch(() => null);
    return { plan: await num(/[\d,]+\s+Google Flow credits/), extra: await num(/^[\d,]+\s+AI credits/), resets };
  } catch {
    return null;
  } finally {
    await page.keyboard.press('Escape').catch(() => {});
    await closeOverlays(page);
  }
}

const creditsReadAt = new Map<BrowserAccount, number>();

/** Read the credits now and then (not every job: it opens a menu), for the status banner and the choice of account. */
async function noteCredits(page: Page, account: BrowserAccount, force = false): Promise<{ plan: number | null; extra: number | null } | null> {
  if (!force && Date.now() - (creditsReadAt.get(account) ?? 0) < 5 * 60_000) return null;
  creditsReadAt.set(account, Date.now());
  if (apiMode()) {
    const n = (await apiAccount(page))?.credits ?? null;
    if (n === null) return null;
    const c = { plan: n, extra: null };
    await rememberCredits(account, c).catch(() => {});
    return c;
  }
  const credits = await readFlowCredits(page).catch(() => null);
  if (credits) await rememberCredits(account, credits).catch(() => {});
  return credits;
}

/**
 * The Flow accounts in the order a job should try them: not waiting on their
 * holder, most credits left, the first account on a tie. An account checked
 * and found signed out is left out (it would only fail), unless it is the
 * only one — then its error says what to do.
 */
export async function flowOrder(): Promise<BrowserAccount[]> {
  // Off, signed-out and resting accounts (lib/accounts/health.ts) are left out;
  // when none is left, a short rest is waited out, else the error says why.
  const list = await orderOrWait('Google Flow', await knownAccounts('flow'), (x) => `browser:${x.account}`);
  const left = (k: (typeof list)[number]['known']) => (k?.credits ? (k.credits.plan ?? 0) + (k.credits.extra ?? 0) : null);
  const usable = list.filter(({ known }) => known?.signedIn !== false);
  const pool = usable.length ? usable : list.slice(0, 1);
  const ranked = pool
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => {
      const blocked = Number(Boolean(a.known?.blocked)) - Number(Boolean(b.known?.blocked));
      if (blocked) return blocked;
      // Unknown credits rank after known ones with some left, before empty ones.
      const la = left(a.known) ?? 0.5;
      const lb = left(b.known) ?? 0.5;
      return lb - la || a.i - b.i;
    })
    .map((x) => x.account);
  // The user's order on the Accounts page, when set to Manual (lib/accounts/priority.ts).
  return applyPriority('browser:flow', ranked, (a) => `browser:${a}`);
}

/** Errors about the account, not the prompt: another account can do the job. */
const OTHER_ACCOUNT = (message: string) =>
  message.startsWith(FLOW_OUT_OF_CREDITS) || message.startsWith(FLOW_LOW_CREDITS) || message.startsWith(FLOW_NEEDS_CONSENT) || isNeedsYou(message) || message.startsWith(FLOW_NOT_SIGNED_IN);

/**
 * A job on one of the Flow accounts: first a free one (not used by this
 * process, not held by another), else wait for the best. When the account
 * cannot do it (no credits, a notice to answer, signed out) the next account
 * takes the job; a failed generation or a refused prompt is not passed on —
 * that is about the prompt, and a started clip may already have been paid for.
 */
async function run<T>(signal: AbortSignal | undefined, job: (page: Page) => Promise<T>, only?: BrowserAccount, prefer?: (account: BrowserAccount) => boolean, pin?: BrowserAccount | null): Promise<T> {
  // `only`: that account and no other, even turned off (a test of one account, scripts/qc-arena/try-shot.ts).
  if (only) return runOn(only, signal, job);
  if (pin) return runPinned(pin, signal, job);
  // `prefer`: the accounts that can do the job as planned go first (a short clip: an Ultra plan), the others stay as a fallback.
  const ranked = await flowOrder();
  const order = prefer ? [...ranked.filter(prefer), ...ranked.filter((a) => !prefer(a))] : ranked;
  const tried = new Set<BrowserAccount>();
  let last: unknown = null;
  for (const wait of [false, true]) {
    for (const account of order) {
      if (tried.has(account) || (!wait && full(account))) continue;
      try {
        return await runOn(account, signal, job, wait ? undefined : 0);
      } catch (err) {
        if (err instanceof BrowserBusy) continue;
        tried.add(account);
        const message = err instanceof Error ? err.message : String(err);
        // Stopped before its paid call because this account went to rest meanwhile (stopIfResting):
        // nothing was spent, another account can take it.
        if (signal?.aborted || !(OTHER_ACCOUNT(message) || err instanceof AllAccountsResting)) throw err;
        last = err;
        if (order.some((a) => !tried.has(a))) {
          console.warn(`[flow] ${accountInfo(account).name}: ${message.slice(0, 120)} — trying the next account`);
          logSwitch(`browser:${account}`, message.slice(0, 160));
        }
      }
    }
  }
  throw last ?? new Error('Google Flow: no account is usable. Open Accounts and connect one.');
}

/**
 * A run pinned to one Flow account (its video choice "flow:<model>@<account>", the
 * owner's pick): that account only, never passed on to another. While it is off,
 * resting, paced or signed out the job is "not sent" (AllAccountsResting), so the
 * auto-fix waits for it instead of spending one of the shot's tries.
 */
async function runPinned<T>(account: BrowserAccount, signal: AbortSignal | undefined, job: (page: Page) => Promise<T>): Promise<T> {
  // As orderOrWait does for the shared pool: a pace gap is waited out (up to WAIT_FOR_PACE_MS),
  // a short rest too (WAIT_FOR_REST_MS); anything longer leaves the job "not sent".
  for (;;) {
    const blocked = blockedReason(`browser:${account}`);
    if (!blocked) break;
    const left = blocked.until ? blocked.until - Date.now() : Infinity;
    const wait = blocked.kind === 'pace' ? WAIT_FOR_PACE_MS : blocked.kind === 'rest' ? WAIT_FOR_REST_MS : 0;
    if (left > wait) throw new AllAccountsResting(`${accountInfo(account).name} (this run's only Flow account)`, blocked.until ?? null, blocked.reason, blocked.kind === 'pace');
    await sleep(Math.max(250, left + 250), signal);
  }
  return runOn(account, signal, job);
}

/** No free place on this account in this process: by API, all its slots; by the page, its one window. */
const full = (account: BrowserAccount) => (apiMode() ? slotsHere(account) >= flowSlots() : busyHere(account));

/** Jobs by API share the account's tab: the first one puts it on the project, the others wait for that. */
const preparing = new Map<BrowserAccount, Promise<unknown>>();
function prepared(account: BrowserAccount, page: Page): Promise<void> {
  const prev = preparing.get(account) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => openProjectOrAsk(page, account));
  preparing.set(account, next.catch(() => undefined));
  return next;
}

/** Accounts whose Chrome is to be started afresh (flagged) once their running jobs are done. */
const restartPending = new Set<BrowserAccount>();

/** One job on one account; when its page stopped answering before anything was sent, once more on a new connection. */
async function runOn<T>(account: BrowserAccount, signal: AbortSignal | undefined, job: (page: Page) => Promise<T>, waitMs?: number): Promise<T> {
  try {
    return await runOnce(account, signal, job, waitMs);
  } catch (err) {
    if (!(err instanceof FlowStuck) || err.paid || signal?.aborted) throw err;
    console.warn(`[flow] ${accountInfo(account).name}: ${err.message} Trying once more.`);
    return runOnce(account, signal, job, waitMs);
  }
}

async function runOnce<T>(account: BrowserAccount, signal: AbortSignal | undefined, job: (page: Page) => Promise<T>, waitMs?: number): Promise<T> {
  const api = apiMode();
  const lock = <R>(fn: () => Promise<R>) =>
    api ? shared(account, flowSlots(), fn, waitMs === undefined ? undefined : { waitMs }) : exclusive(account, fn, waitMs === undefined ? undefined : { waitMs });
  let drop: () => Promise<void> = async () => {};
  let givenUp = false;
  const work = async () => {
    if (signal?.aborted) throw new Error('Cancelled by user');
    const { page, detach } = await openUnlessOver(workPage(account), () => givenUp || Boolean(signal?.aborted));
    drop = detach;
    pageAccount.set(page, account);
    let restartChrome = false;
    const sent = startsOn(page);
    try {
      if (api) {
        await prepared(account, page);
        const out = await job(page);
        await rememberBlocked(account, null).catch(() => {});
        await clearFlags(account).catch(() => {});
        noteSuccess(`browser:${account}`);
        clearNeedsLogin(`browser:${account}`);
        return out;
      }
      await openProjectOrAsk(page, account);
      // A notice left open by an earlier job blocks every click.
      if (
        await page
          .getByText('Rights to use this image')
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        throw new Error(`${FLOW_NEEDS_CONSENT} Open the Flow window, read the "Rights to use this image" notice and answer it yourself, then retry.`);
      }
      await dismissNotices(page);
      await closeSettings(page);
      await scrollToTop(page);
      await clearComposer(page);
      await agentOff(page);
      const out = await job(page);
      await rememberBlocked(account, null).catch(() => {});
      await clearFlags(account).catch(() => {});
      noteSuccess(`browser:${account}`);
      clearNeedsLogin(`browser:${account}`);
      await noteCredits(page, account).catch(() => {});
      return out;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const id = `browser:${account}`;
      if (message.startsWith(FLOW_NEEDS_CONSENT) || isNeedsYou(message)) {
        // It needs the account holder: the window comes on the screen, jobs go to the other accounts meanwhile.
        await askPerson(account, page, message);
        noteFailure(id, { kind: 'quota', reason: NEEDS_YOU_REASON });
      }
      // Google flagged the account ("We noticed some unusual activity"): more jobs now
      // would look worse. Rest it 5, 10, then 30 minutes (flags in a row), and start its
      // Chrome afresh for the next job — the page reloaded from scratch, as Flow advises.
      if (/unusual activity/i.test(message)) {
        const count = await rememberFlag(account).catch(() => 1);
        const ms = flaggedRestMs(count);
        const minutes = Math.round(ms / 60_000);
        const note = `${accountInfo(account).name}: Flow flagged unusual activity (${count} in a row) — resting ${minutes} min, Chrome restarted. If it keeps coming back, open its Flow window and check it yourself.`;
        await rememberBlocked(account, note).catch(() => {});
        noteFailure(id, { kind: 'quota', reason: `Flow flagged unusual activity (${count} in a row, resting ${minutes} min)`, resetAt: Date.now() + ms, maxMs: ms });
        restartChrome = true;
      }
      // Too few credits for this job: read them again (the order puts emptier accounts last)
      // and mark it, so the next jobs try the others first. Not rested: cheaper jobs may still fit.
      if (message.startsWith(FLOW_LOW_CREDITS)) {
        await noteCredits(page, account, true).catch(() => null);
        await rememberBlocked(account, message).catch(() => {});
      }
      if (message.startsWith(FLOW_NOT_SIGNED_IN)) {
        await rememberAccount(account, false, null).catch(() => {});
        markNeedsLogin(id, `${accountInfo(account).name} is not signed in.`);
        // Signed out: its window comes on the screen, on this tab, for the sign-in.
        await showTab(account, page).catch(() => revealWindows(account));
      }
      if (/Start button is disabled/.test(message)) {
        const credits = await noteCredits(page, account, true).catch(() => null);
        if (credits && !credits.plan && !credits.extra) {
          const out = `${FLOW_OUT_OF_CREDITS} Add credits to ${accountInfo(account).name}'s Google account, then retry.`;
          await rememberBlocked(account, out).catch(() => {});
          noteFailure(`browser:${account}`, { kind: 'quota', reason: 'out of Flow and AI credits' });
          throw new Error(out);
        }
      }
      throw afterStart(err, page, sent);
    } finally {
      if (!api) await closeSettings(page).catch(() => {});
      await detach();
      // Flagged: this account's Chrome is closed, the next job opens it again (still inside the lock).
      // Not while another job of this account is still running in that Chrome (a clip already
      // started and paid for would be lost, seen 2026-11-18 on flow-3: "Target page … closed"):
      // the last job of the account to finish closes it.
      if (restartChrome) restartPending.add(account);
      if (restartPending.has(account) && (!api || slotsHere(account) <= 1)) {
        restartPending.delete(account);
        await closeChromeNow(account).catch(() => {});
        console.warn(`[flow] ${accountInfo(account).name}: Chrome closed after "unusual activity"; it starts afresh at the next job.`);
      }
    }
  };
  return lock(() => untilGivenUp(work(), { ms: JOB_LIMIT_MS, signal, drop: () => ((givenUp = true), drop()) }));
}

// ── By API (flowApi.ts) ─────────────────────────────────────────────────────

/** Send again on "too many jobs at once" (CONCURRENT_LIMIT_REACHED): wait 30 s, up to 6 times. */
async function busyRetry<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let i = 1; ; i++) {
    // Every send is paid for: a stop during the uploads must not reach Flow as a new clip.
    if (signal?.aborted) throw new Error('Cancelled by user');
    try {
      return await send();
    } catch (err) {
      if (!isBusy(err) || i >= BUSY_TRIES) throw err;
      console.warn(`[flow] ${(err as Error).message} — sending again in ${BUSY_WAIT_MS / 1000}s (${i}/${BUSY_TRIES - 1})`);
      await sleep(BUSY_WAIT_MS, signal);
    }
  }
}

function mediaExt(data: Buffer): string {
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (data[0] === 0x89 && data[1] === 0x50) return 'png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF') return 'webp';
  return 'jpg';
}

/**
 * A finished clip's mp4. Right after Flow says "done" its 720p file (=m22) can
 * answer 404 for a while (seen 2026-11-17 with two clips at once: both lost at
 * the download, fetched fine minutes later), so it is asked for again every
 * 5 s for up to 3 minutes, with the browser's cookies.
 */
async function fetchClip(page: Page, url: string, signal?: AbortSignal): Promise<Buffer> {
  let last = '';
  for (const until = Date.now() + 3 * 60_000; ; ) {
    const res = await page.context().request.get(url).catch((err: Error) => err);
    if (!(res instanceof Error) && res.ok()) {
      const data = Buffer.from(await res.body());
      if (isMedia(data)) return data;
      last = `not media (${res.headers()['content-type']})`;
    } else last = res instanceof Error ? res.message.slice(0, 120) : `HTTP ${res.status()}`;
    if (Date.now() >= until) throw new Error(`Flow: the finished clip would not download (${last}).`);
    await sleep(5000, signal);
  }
}

/**
 * A job by API that got ready on an account which went to rest meanwhile (another job of it
 * was flagged, it was turned off or signed out): stopped before its paid call, as "not sent"
 * (AllAccountsResting), so it costs no credits and no try. Without this, the second clip of
 * flow-3 went out 16 s after the first was flagged (2026-11-18) and earned it a second flag.
 * Pace is not checked here: this job's own start already counts in it.
 */
function stopIfResting(account: BrowserAccount | undefined): void {
  if (!account) return;
  const id = `browser:${account}`;
  const h = health(id);
  const name = `${accountInfo(account).name} (it went to rest while this job got ready)`;
  if (h.off) throw new AllAccountsResting(name, null, 'turned off');
  if (h.needsLogin) throw new AllAccountsResting(name, null, h.needsLogin.reason);
  const rest = restNow(id, null, h);
  if (rest) throw new AllAccountsResting(name, rest.until, rest.reason);
}

/** Before the paid call: a failure while the account went to rest (its Chrome closed under us) is "not sent". */
async function beforeStart<T>(account: BrowserAccount | undefined, step: () => Promise<T>): Promise<T> {
  stopIfResting(account);
  try {
    return await step();
  } catch (err) {
    stopIfResting(account);
    throw err;
  }
}

async function apiImage(page: Page, args: { prompt: string; aspectRatio: string; referenceFiles: string[]; model: string }, signal?: AbortSignal): Promise<FlowResult> {
  const account = pageAccount.get(page);
  const references: Media[] = [];
  for (const file of args.referenceFiles) references.push(await beforeStart(account, () => uploadImage(page, file)));
  stopIfResting(account);
  if (account) noteStart(`browser:${account}`);
  const url = await busyRetry(() => (stopIfResting(account), generateImage(page, { prompt: args.prompt, aspect: flowAspect(args.aspectRatio, false), model: args.model, references }, signal)), signal);
  const data = await download(page, url);
  return { data, ext: mediaExt(data) };
}

async function apiVideo(
  page: Page,
  args: { prompt: string; aspectRatio: string; lengthS: number; startFile: string; endFile?: string | null; model: string },
  signal?: AbortSignal,
): Promise<FlowResult> {
  const account = pageAccount.get(page);
  const name = account ? accountInfo(account).name : 'Flow';
  const plan = await apiAccount(page);
  const ultra = Boolean(plan?.ultra);
  // Lengths: Veo makes 4/6/8 s on Ultra, 8 s on the others; Omni 4/6/8/10 s on both.
  const offered = /veo/i.test(args.model) ? (ultra ? [4, 6, 8] : [8]) : [4, 6, 8, 10];
  if (account) await rememberVideoLengths(account, args.model, ultra || !/veo/i.test(args.model) ? offered : []).catch(() => {});
  const length = pickLength(offered, args.lengthS);
  const cost = videoCost(args.model, length, ultra);
  if (plan?.credits != null) {
    if (account) await rememberCredits(account, { plan: plan.credits, extra: null }).catch(() => {});
    if (plan.credits < cost) throw new Error(`${FLOW_LOW_CREDITS} ${name} has ${plan.credits} credits; ${args.model} ${length}s costs ${cost} — another account takes it; add credits to use this one again.`);
  }
  const aspect = flowAspect(args.aspectRatio, true) as '9:16' | '16:9';
  const start = await beforeStart(account, () => uploadImage(page, args.startFile));
  const end = args.endFile ? await beforeStart(account, () => uploadImage(page, args.endFile!)) : null;
  stopIfResting(account);
  if (account) noteStart(`browser:${account}`);
  // Checked again right before each paid call (busyRetry tries again after "busy").
  const started = await busyRetry(() => (stopIfResting(account), startVideo(page, { prompt: args.prompt, aspect, model: args.model, start, end, lengthS: length, ultra })), signal);
  console.log(`[flow] ${name}: ${args.model} ${length}s started as ${started.id} (${cost} credits${started.credits != null ? `, ${started.credits} left` : ''})`);
  if (account && started.credits != null) await rememberCredits(account, { plan: started.credits, extra: null }).catch(() => {});
  const deadline = Date.now() + VIDEO_TIMEOUT_MS;
  while (Date.now() < deadline) {
    // Flow's page checks every 5 s; a little jitter so several clips do not tick together.
    await sleep(API_POLL_MS + Math.floor(Math.random() * 1500), signal);
    const state = await videoState(page, started.id).catch((err: Error) => ({ state: 'error' as const, reason: err.message }));
    if (state.state === 'running' || state.state === 'error') continue;
    if (state.state === 'failed') throw new Error(state.reason);
    const data = await fetchClip(page, state.url, signal);
    return { data, ext: mediaExt(data), durationS: length };
  }
  // Not "generation failed": that is Flow's own (refunded) failure, tried again by itself
  // (providers/browser.ts RETRYABLE). This clip may still come, and is paid for.
  throw new Error(`Flow: the clip was not done after ${Math.round(VIDEO_TIMEOUT_MS / 60_000)} minutes. It may still finish and be charged: look in the Flow window before making it again.`);
}

async function typeAndStart(page: Page, prompt: string): Promise<{ job: string; ids: Set<string>; srcs: Set<string>; at: number }> {
  const box = page.locator('.ProseMirror[contenteditable=true]').first();
  await box.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(prompt);
  const start = page.locator('button[aria-label="Start generation"]');
  // When the job costs more than the credits left, Flow shows this in Start's place.
  const short = page.locator('button[aria-label="Insufficient credits warning"]');
  // It enables a moment after the text is in, and stays off while a slot is loading.
  const ready = async () => (await start.count()) > 0 && (await start.isEnabled().catch(() => false));
  for (let i = 0; i < 30 && !(await ready()); i++) {
    if (await short.isVisible().catch(() => false)) {
      const account = pageAccount.get(page);
      throw new Error(`${FLOW_LOW_CREDITS} ${account ? accountInfo(account).name : 'This account'} shows "Insufficient credits" for it — another account takes it; add credits to use this one again.`);
    }
    await page.waitForTimeout(500);
  }
  if (!(await start.count())) throw new Error('Flow: the Start button is missing from the prompt box.');
  if (await start.isDisabled()) throw new Error('Flow: the Start button is disabled (out of credits, or a slot still loading).');
  await scrollToTop(page);
  const before = await readTiles(page);
  const ids = new Set(before.map((t) => t.id).filter((id): id is string => Boolean(id)));
  const srcs = new Set(before.map((t) => t.src).filter((u): u is string => Boolean(u)));
  await markBefore(page);
  await start.click();
  // The generation started: counted for the account's pace (lib/accounts/pacing.ts).
  const account = pageAccount.get(page);
  if (account) noteStart(`browser:${account}`);
  return { job: randomUUID(), ids, srcs, at: Date.now() };
}

export function flowImage(args: { prompt: string; aspectRatio: string; referenceFiles: string[]; model?: string; account?: BrowserAccount; pin?: BrowserAccount | null }, signal?: AbortSignal): Promise<FlowResult> {
  const model = currentImageModel(args.model ?? FLOW_IMAGE_MODEL);
  if (apiMode()) return run(signal, (page) => apiImage(page, { ...args, model }, signal), args.account, undefined, args.pin);
  return run(signal, async (page) => {
    const pop = await openSettings(page);
    await pickRadio(pop, 'Image', 'mode');
    await pickModel(page, pop, model);
    await pickImageAspect(page, pop, flowAspect(args.aspectRatio, false));
    await pickImageQuality(pop);
    await pickRadio(pop, 'x1', 'count');
    await closeSettings(page);

    for (const file of args.referenceFiles) {
      await addImage(page, page.locator('button[aria-label="Add ingredients to the prompt box"]').first(), file);
    }
    const started = await typeAndStart(page, args.prompt);
    return waitForResult(page, args.prompt, started, 'image', IMAGE_TIMEOUT_MS, signal);
  }, args.account, undefined, args.pin);
}

export function flowVideo(
  args: { prompt: string; aspectRatio: string; lengthS: number; startFile: string; endFile?: string | null; model?: string; account?: BrowserAccount; pin?: BrowserAccount | null },
  signal?: AbortSignal,
): Promise<FlowResult> {
  const model = args.model ?? FLOW_VIDEO_MODEL;
  // The length the shot was planned for (flowPlanLengths): accounts that offer it go first,
  // so the clip comes back as long as its motion words and cut were worked out for.
  const planned = pickLength(flowPlanLengths(model), args.lengthS);
  const offers = (a: BrowserAccount) => Boolean(knownAllSync()[a]?.videoLengths?.[model]?.includes(planned));
  const prefer = planned < Math.max(...flowVideoLengths(model)) ? offers : undefined;
  if (apiMode()) return run(signal, (page) => apiVideo(page, { ...args, model }, signal), args.account, prefer, args.pin);
  return run(signal, async (page) => {
    await silentVideos(page);
    const pop = await openSettings(page);
    await pickRadio(pop, 'Video', 'mode');
    await pickRadio(pop, 'Frames', 'video mode');
    await pickModel(page, pop, model);
    await pickRadio(pop, flowAspect(args.aspectRatio, true), 'aspect');
    // The lengths this account's settings offer for the model: 4/6/8s for Veo on an
    // Ultra plan, none on the others (Veo then makes 8s), 4/6/8/10s for Omni.
    const offered = await offeredLengths(pop);
    const account = pageAccount.get(page);
    if (account) await rememberVideoLengths(account, model, offered).catch(() => {});
    const length = offered.length ? pickLength(offered, args.lengthS) : pickLength(flowVideoLengths(model), args.lengthS);
    if (offered.length > 1) await pickRadio(pop, `${length}s`, 'length');
    if (length !== planned) console.warn(`[flow] ${account ? accountInfo(account).name : 'Flow'} makes ${length}s where the shot was planned for ${planned}s (its plan offers ${offered.join('/') || 'no'} lengths)`);
    await pickRadio(pop, 'x1', 'count');
    const cost = await pop
      .locator('.credit-cost-label')
      .innerText()
      .catch(() => '');
    await closeSettings(page);
    if (cost) console.log(`[flow] ${model}, ${length}s: ${cost}`);

    await addImage(
      page,
      page
        .locator('button')
        .filter({ hasText: exactly('Start') })
        .first(),
      args.startFile,
    );
    if (args.endFile)
      await addImage(
        page,
        page
          .locator('button')
          .filter({ hasText: exactly('End') })
          .first(),
        args.endFile,
      );
    const started = await typeAndStart(page, args.prompt);
    const out = await waitForResult(page, args.prompt, started, 'video', VIDEO_TIMEOUT_MS, signal);
    return { ...out, durationS: length };
  }, args.account, planned < Math.max(...flowVideoLengths(model)) ? offers : undefined, args.pin);
}

/** The shortest length that covers the shot, else the longest there is. */
function pickLength(lengths: number[], wanted: number): number {
  const sorted = [...lengths].sort((a, b) => a - b);
  return sorted.find((l) => l >= wanted) ?? sorted[sorted.length - 1];
}

/** The "Ns" length choices in the open video settings ([] when there are none). */
async function offeredLengths(pop: Locator): Promise<number[]> {
  const texts = await pop
    .locator('button[role=radio]')
    .allInnerTexts()
    .catch(() => [] as string[]);
  return [...new Set(texts.map((t) => t.trim().match(/^(\d+)s$/)?.[1]).filter(Boolean).map(Number))].sort((a, b) => a - b);
}

/**
 * The clip lengths to plan a shot with on Flow, for a model. A plan is made
 * before an account is picked, so it takes the most choice any Flow account in
 * use offers (an Ultra plan: Veo 3.1 at 4/6/8s), and flowVideo then sends the
 * clip to an account that offers that length. Lengths are learnt at each
 * account's video jobs (rememberVideoLengths); until then, the model's own.
 */
export function flowPlanLengths(model: string = FLOW_VIDEO_MODEL): number[] {
  const all = knownAllSync();
  let best: number[] = [];
  for (const [account, known] of Object.entries(all)) {
    if (!account.startsWith('flow') || known?.removed || known?.signedIn === false) continue;
    const h = health(`browser:${account}`);
    if (h.off || h.needsLogin) continue;
    const lengths = known?.videoLengths?.[model] ?? [];
    if (lengths.length > best.length) best = lengths;
  }
  return best.length ? best : flowVideoLengths(model);
}
