import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { noteStart, withinLimit } from './flowStuck';
import type { Page } from 'playwright-core';

/**
 * Google Flow by its own calls, made from inside the account's Flow tab
 * (the way G-Labs Studio works, owner's choice 2026-11-17) instead of
 * clicking the page. Sniffed 2026-11-17, see docs/flow-api.md.
 *
 * Every call is a batchexecute RPC on flow.google.com, sent by fetch() in the
 * page: the account's cookies, Chrome's own headers and the page's XSRF token
 * (WIZ_global_data.SNlM0e) go with it, so it looks like the page's own calls.
 * Paid calls (upload, image, video) carry a fresh reCAPTCHA Enterprise token
 * made in the same page, one per call.
 */

const RECAPTCHA_KEY = '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV';
/** The tool id every call's client context carries (PINHOLE = Flow). */
const TOOL = 22;

/** Flow's public error codes (from its page script, 2026-11-17), the ones the tool acts on. */
const PUBLIC_ERRORS: Record<number, string> = {
  1: 'UNSAFE_GENERATION',
  2: 'USER_QUOTA_REACHED',
  3: 'USER_REQUESTS_THROTTLED',
  4: 'HIGH_TRAFFIC',
  5: 'MODEL_DISABLED_DUE_TO_TRAFFIC',
  7: 'NON_ENGLISH_PROMPT',
  8: 'UNSAFE_IMAGE_UPLOAD',
  9: 'GENERATION_ALREADY_IN_PROGRESS',
  11: 'MODEL_ACCESS_DENIED',
  12: 'PROMINENT_PEOPLE_FILTER_FAILED',
  14: 'VIOLENCE_FILTER',
  15: 'DANGER_FILTER',
  16: 'SEXUAL',
  17: 'MINOR_UPLOAD',
  18: 'SEXUAL_UPLOAD',
  19: 'PROMINENT_PEOPLE_UPLOAD',
  20: 'PHOTOREAL_UPLOAD',
  21: 'MINOR',
  22: 'MINOR_HARM_UPLOAD',
  24: 'PROMINENT_PEOPLE_INPUT_IMAGE',
  25: 'MINOR_INPUT_IMAGE',
  26: 'UNKNOWN_IMAGE_FILE_FORMAT',
  27: 'VIDEO_GENERATION_TIMED_OUT',
  28: 'MODEL_OVERLOADED',
  31: 'IMAGE_TOO_LARGE',
  32: 'PER_MODEL_DAILY_QUOTA_REACHED',
  33: 'AUDIO_FILTERED',
  35: 'SOMETHING_WENT_WRONG',
  41: 'IP_INPUT_IMAGE',
  44: 'IMAGE_TOO_SMALL',
  45: 'USER_REGION_DISALLOWED',
  47: 'IMAGE_OUTPUT_IP_FILTER',
  48: 'WORKSPACE_ACCOUNT_QUOTA_REACHED',
  49: 'UNUSUAL_ACTIVITY',
  50: 'UNUSUAL_ACTIVITY_TOO_MUCH_TRAFFIC',
  51: 'CONCURRENT_LIMIT_REACHED',
  61: 'REPUTATIONAL',
  63: 'UNDERSPECIFIED_ANIMAL',
  68: 'VERTEX_SAFETY_FILTER_TRIGGERED',
  70: 'VERTEX_QUOTA_EXHAUSTED',
  72: 'VERTEX_SERVICE_UNAVAILABLE',
  76: 'USER_BANNED',
};

/** A refused or failed call: `reason` is Flow's public error name when it gave one. */
export class FlowApiError extends Error {
  constructor(
    message: string,
    readonly rpc: string,
    readonly reason: string | null,
    readonly raw: string,
  ) {
    super(message);
  }
}

/** Find Flow's public error code in an error's details (the number next to its type URL), else null. */
function publicReason(details: unknown): string | null {
  const json = JSON.stringify(details ?? null);
  // Details look like [code, null, [["type.googleapis.com/…", [<public error>, …]]]]: take the
  // numbers that sit inside a type-URL entry, and the first one Flow names.
  for (const m of json.matchAll(/"type\.googleapis\.com\/[^"]+",\[?\[?(\d+)/g)) {
    const name = PUBLIC_ERRORS[Number(m[1])];
    if (name) return name;
  }
  const named = json.match(/PUBLIC_ERROR_([A-Z_]+)/);
  return named ? named[1] : null;
}

/**
 * The message the rest of the tool reads (flow.ts runOn, providers/browser.ts,
 * queue/autoFix.ts match these words): unusual activity → rest the account;
 * credits → another account; prominent people → retry without names; policy
 * words → not retried; "generation failed" → one more try.
 */
function messageFor(rpc: string, reason: string | null, raw: string): string {
  const r = reason ?? '';
  if (/UNUSUAL_ACTIVITY/.test(r)) return `Flow: We noticed some unusual activity (${r}).`;
  // Same words as flow.ts FLOW_LOW_CREDITS (not imported: flow.ts imports this file).
  if (/USER_QUOTA_REACHED|PER_MODEL_DAILY_QUOTA|WORKSPACE_ACCOUNT_QUOTA|VERTEX_QUOTA/.test(r)) return `Flow: not enough credits left for this job. (${r})`;
  if (/PROMINENT_PEOPLE/.test(r)) return `Flow: refused — prominent people (${r}).`;
  if (/UNSAFE|FILTER|SEXUAL|MINOR|VIOLENCE|DANGER|REPUTATIONAL|IP_|PHOTOREAL/.test(r)) return `Flow: refused by its content policy (${r}).`;
  if (/CONCURRENT_LIMIT|ALREADY_IN_PROGRESS|THROTTLED/.test(r)) return `Flow: too many jobs at once on this account (${r}).`;
  if (/MODEL_ACCESS_DENIED/.test(r)) return `Flow: this account's plan cannot use that model (${r}).`;
  if (/USER_BANNED|REGION/.test(r)) return `Flow: the account is blocked (${r}).`;
  // The model was taken off Flow (Veo 3.1 - Fast, 2026-12-05): no account can make it. Read from the raw answer too (the reason sits in a nested ErrorInfo).
  if (/DEPRECATED_MODEL/.test(r) || /DEPRECATED_MODEL/.test(raw)) return 'Flow: this video model is no longer offered by Flow (DEPRECATED_MODEL_KEY). Pick another model.';
  if (r) return `Flow: generation failed — ${r}.`;
  return `Flow: generation failed — ${rpc} answered ${raw.slice(0, 200)}`;
}

/** Concurrent-limit refusals: the job waits and sends again instead of failing. */
export const isBusy = (err: unknown) => err instanceof FlowApiError && /CONCURRENT_LIMIT|ALREADY_IN_PROGRESS|THROTTLED/.test(err.reason ?? '');

/** The project the tab is on (/project/<id>). */
export function projectOf(page: Page): string {
  const m = page.url().match(/\/project\/([0-9a-f-]{36})/);
  if (!m) throw new Error(`Flow: the tab is not on a project (${page.url()}).`);
  return m[1];
}

/** The calls that start something: with no answer, it may be made (and charged) all the same. */
const STARTS = new Set(['nprQif', 'eb1hJf', 'ogiZ0b', 'Z9cAtf']);
/** Longest wait for one call's answer: an upload carries a whole picture, a start can be slow. */
const RPC_LIMIT_MS = 60_000;
const SLOW_RPC_LIMIT_MS = 3 * 60_000;
const CAPTCHA_LIMIT_MS = 60_000;

/** One batchexecute call from inside the page. Returns the answer's data, parsed. */
export async function rpc<T = unknown>(page: Page, rpcid: string, args: unknown): Promise<T> {
  const sourcePath = new URL(page.url()).pathname;
  const starts = STARTS.has(rpcid);
  if (starts) noteStart(page);
  const asked = page.evaluate(
    async ({ rpcid, inner, sourcePath }) => {
      const w = (window as unknown as { WIZ_global_data?: Record<string, string> }).WIZ_global_data;
      if (!w?.SNlM0e) return { status: 0, text: 'no WIZ_global_data on the page (signed out?)' };
      const q = new URLSearchParams({ rpcids: rpcid, 'source-path': sourcePath, bl: w.cfb2h, 'f.sid': w.FdrFJe, hl: 'en', _reqid: String(100000 + Math.floor(Math.random() * 900000)), rt: 'c' });
      const body = new URLSearchParams({ 'f.req': JSON.stringify([[[rpcid, inner, null, 'generic']]]), at: w.SNlM0e });
      const r = await fetch(`/_/AiSandboxAngularFrontend/data/batchexecute?${q}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8', 'x-same-domain': '1' },
        body,
        credentials: 'include',
      });
      return { status: r.status, text: await r.text() };
    },
    { rpcid, inner: JSON.stringify(args), sourcePath },
  );
  const res = await withinLimit(asked, starts || rpcid === 'maseQ' ? SLOW_RPC_LIMIT_MS : RPC_LIMIT_MS, starts ? 'starting it' : rpcid === 'maseQ' ? 'uploading a frame' : `call ${rpcid}`, starts);
  if (res.status === 0) throw new FlowApiError(`Google Flow is not signed in. ${res.text}`, rpcid, null, res.text);
  if (res.status === 401 || res.status === 403) throw new FlowApiError(`Flow: ${rpcid} refused with HTTP ${res.status} (signed out, or the page is stale).`, rpcid, null, res.text.slice(0, 500));
  if (res.status !== 200) throw new FlowApiError(`Flow: generation failed — ${rpcid} HTTP ${res.status}.`, rpcid, null, res.text.slice(0, 500));
  // )]}' then length-prefixed chunks; the answer is the "wrb.fr" row for this rpc.
  for (const line of res.text.split('\n')) {
    if (!line.startsWith('[')) continue;
    let rows: unknown[][];
    try {
      rows = JSON.parse(line) as unknown[][];
    } catch {
      continue;
    }
    for (const row of rows) {
      if (row[0] !== 'wrb.fr' || row[1] !== rpcid) continue;
      if (typeof row[2] === 'string') return JSON.parse(row[2]) as T;
      const raw = JSON.stringify(row.slice(2));
      const reason = publicReason(row[5]);
      throw new FlowApiError(messageFor(rpcid, reason, raw), rpcid, reason, raw);
    }
    if (rows.some((r) => r[0] === 'er')) throw new FlowApiError(`Flow: generation failed — ${rpcid} answered an error ${line.slice(0, 200)}`, rpcid, null, line);
  }
  throw new FlowApiError(`Flow: generation failed — no answer for ${rpcid}.`, rpcid, null, res.text.slice(0, 500));
}

/** A fresh reCAPTCHA Enterprise token from the page (Flow's own script loads grecaptcha on the project page). */
export async function captcha(page: Page, action: 'IMAGE_GENERATION' | 'VIDEO_GENERATION' | 'UPLOAD_IMAGE'): Promise<string> {
  const asked = page.evaluate(
    async ({ key, action }) => {
      const g = (window as unknown as { grecaptcha?: { enterprise?: { ready: (f: () => void) => void; execute: (k: string, o: { action: string }) => Promise<string> } } }).grecaptcha;
      for (let i = 0; i < 40 && !g?.enterprise?.execute; i++) await new Promise((r) => setTimeout(r, 250));
      const e = (window as unknown as { grecaptcha?: { enterprise?: { ready: (f: () => void) => void; execute: (k: string, o: { action: string }) => Promise<string> } } }).grecaptcha?.enterprise;
      if (!e?.execute) return null;
      await new Promise<void>((r) => e.ready(() => r()));
      return e.execute(key, { action });
    },
    { key: RECAPTCHA_KEY, action },
  );
  const token = await withinLimit(asked, CAPTCHA_LIMIT_MS, 'the reCAPTCHA check');
  if (!token) throw new Error('Flow: the page has no reCAPTCHA (reload the Flow tab).');
  return token;
}

/** The client context every paid call carries: tool, project, reCAPTCHA token. */
const clientContext = (project: string, token: string) => [null, TOOL, null, null, null, project, null, null, null, null, [token, 1]];
const uuid = () => randomUUID().toUpperCase();
const seed = () => Math.floor(Math.random() * 2_000_000_000);

// ── Uploads ─────────────────────────────────────────────────────────────────

export interface Media {
  id: string;
  width: number;
  height: number;
}

/** Uploads made on each project, by file content: an image is uploaded once and its id reused. */
const uploads = new Map<string, Media>();

/** Put an image into the project (one UPLOAD_IMAGE captcha), or reuse the id of the same bytes uploaded before. */
export async function uploadImage(page: Page, file: string): Promise<Media> {
  const bytes = await readFile(file);
  const project = projectOf(page);
  const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 16);
  const key = `${project}:${hash}`;
  const known = uploads.get(key);
  if (known) {
    // Still there? (as29s is free.) Deleted media answers NOT_FOUND.
    const ok = await rpc(page, 'as29s', [known.id]).then(
      () => true,
      () => false,
    );
    if (ok) return known;
    uploads.delete(key);
  }
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const token = await captcha(page, 'UPLOAD_IMAGE');
  const data = await rpc<unknown[]>(page, 'maseQ', [clientContext(project, token), bytes.toString('base64'), mime, 1, null, null, null, null, `ct-${hash}${ext || '.jpg'}`, null, uuid(), uuid()]);
  // [["<mediaId>", "<project>", "<tile>", null, null, [...], [null, [...], [w, h]]], [...]]
  const item = data[0] as unknown[];
  const size = ((item?.[6] as unknown[])?.[2] as number[]) ?? [0, 0];
  const media = { id: String(item?.[0]), width: size[0], height: size[1] };
  if (!media.id || media.id === 'undefined') throw new FlowApiError('Flow: the upload gave no media id.', 'maseQ', null, JSON.stringify(data).slice(0, 300));
  uploads.set(key, media);
  return media;
}

/**
 * The part of an image a clip uses, as Flow sends it: [top, left, bottom,
 * right] in 0–1, null for 0 — the centre cut to the clip's aspect. A
 * 768×1376 frame for a 9:16 clip is [0.0039, null, 0.9961, 1] (seen).
 */
export function cropFor(media: Media, aspect: '9:16' | '16:9'): (number | null)[] {
  const want = aspect === '16:9' ? 16 / 9 : 9 / 16;
  const { width: w, height: h } = media;
  if (!w || !h) return [null, null, 1, 1];
  const z = (n: number) => (n <= 1e-6 ? null : n);
  if (w / h > want) {
    const keep = (h * want) / w;
    const left = (1 - keep) / 2;
    return [null, z(left), 1, 1 - left];
  }
  const keep = w / want / h;
  const top = (1 - keep) / 2;
  return [z(top), null, 1 - top, 1];
}

// ── Credits ─────────────────────────────────────────────────────────────────

/**
 * The account's credits left and plan (nzlxg, free): data[0] credits (38 → 18
 * after a 20-credit clip, seen), data[1] the paid tier — 1 on the Pro plans
 * (flow, flow-2), 2 on Ultra (flow-3).
 */
export async function account(page: Page): Promise<{ credits: number | null; ultra: boolean } | null> {
  const data = await rpc<unknown[]>(page, 'nzlxg', []).catch(() => null);
  if (!data) return null;
  return { credits: typeof data[0] === 'number' ? data[0] : null, ultra: data[1] === 2 };
}

// ── Results ─────────────────────────────────────────────────────────────────

/**
 * The media URL in an answer. Both kinds now come as one lh3 …/asb/<token>
 * link (images too since December 2026; before, a signed flow-content.google
 * link, still taken if it comes back). Only with the browser's cookies:
 * without them it answers 403 with a web page.
 * - An image: the bare link serves a 286×512 preview; "=s0" serves it at full
 *   size (768×1376 for 9:16, checked 2026-12-16). A reference sent with the
 *   prompt is named in the answer by its id only, with no link of its own.
 * - A clip: the bare link serves the poster frame; the page plays it as
 *   /asb/<token>=mm,22,15 (→ itag 22, the 720p mp4 on googlevideo.com), so
 *   "=m22" asks for that mp4 — the same file the click-through path
 *   downloaded (checked 2026-11-17: video/mp4).
 */
function urlIn(data: unknown, kind: 'image' | 'video'): string | null {
  const json = JSON.stringify(data);
  if (kind === 'image') {
    const old = json.match(/https:\/\/flow-content\.google\/image\/[^"\\]+/)?.[0];
    if (old) return old;
  }
  const asb = json.match(/https:\/\/lh3\.googleusercontent\.com\/asb\/[^"\\=]+/)?.[0];
  if (!asb) return null;
  return kind === 'image' ? `${asb}=s0` : `${asb}=m22`;
}

// ── Models (caught from the page's own calls, scripts/qc-arena/dry-flow.ts, 2026-11-17) ──

/**
 * Image model names as the app and Flow's menu show them → Flow's key.
 * Nano Banana 3 (in the menu since December 2026, caught 2026-12-16) keeps one
 * key whatever its Low / Medium / High and 1k / 2k settings: those go in the
 * request itself (IMAGE_QUALITY, IMAGE_SIZE).
 */
export const IMAGE_MODEL_KEYS: Record<string, string> = {
  'Nano Banana 3': 'BELUGA_THINKING_MED',
  'Nano Banana 2.1': 'BELUGA',
  'Nano Banana 2 Lite': 'HARBOR_SEAL',
};

/**
 * Models Flow took away → the one that took their place. Nano Banana Pro
 * (GEM_PIX_2) left the menu in December 2026 and its key is refused
 * (MODEL_ACCESS_DENIED on every account); runs and settings saved with it
 * draw with Nano Banana 3.
 */
const IMAGE_MODEL_RENAMED: Record<string, string> = { 'Nano Banana Pro': 'Nano Banana 3' };

/** The model a saved name means today. */
export function currentImageModel(model: string): string {
  return IMAGE_MODEL_RENAMED[model] ?? model;
}

/**
 * Keys made by Z9cAtf, which answers at once with a media id that is then
 * polled like a clip; the others answer with the picture (ogiZ0b).
 */
const POLLED_IMAGE_KEYS = new Set(['BELUGA_THINKING_MED']);

/** Nano Banana 3's settings as the request carries them: Low 2, Medium 3, High 4; 1k 1, 2k 2. */
const IMAGE_QUALITY = 3;
const IMAGE_SIZE = 1;

/** How long a polled image may take before the job gives up (seen: ~25 s). */
const IMAGE_POLL_MS = 4 * 60_000;

/** Image aspect → Flow's number. */
const IMAGE_ASPECT: Record<string, number> = { '1:1': 1, '9:16': 2, '16:9': 3, '3:4': 4, '4:3': 5 };

/**
 * A clip's model key. Seen 2026-11-17 on a Pro plan (flow-2) and an Ultra one
 * (flow-3), every model × orientation × start/end × length the page offered:
 * - Veo 3.1 Fast 8 s: veo_3_1_i2v_s_fast[_portrait][_ultra][_fl] (Ultra has its own, at half the credits)
 * - Veo 3.1 Fast / Lite 4 or 6 s (Ultra only): veo_3_1_i2v_s_{fast|lite}_{4|6}s[_fl], one key for both orientations
 * - Veo 3.1 Lite 8 s: veo_3_1_i2v_lite, with an end frame veo_3_1_interpolation_lite (both plans, both orientations)
 * - Veo 3.1 Quality 8 s: veo_3_1_i2v_s[_portrait][_fl] (both plans)
 * - Omni 1.1 Flash: abra_i2v_{N}s, with an end frame omni_flash_i2v_{N}s_first_last (N = 4/6/8/10)
 * - Omni 1.2 Flash (new 2026-11, stays after Dec 5): macaron_cookie_i2v_{N}s, with an end frame
 *   macaron_cookie_i2v_fl_{N}s — the page only ever sent N = 10 (its length picker did not take), other N by analogy
 * The orientation itself goes in the call too (1 portrait, 2 landscape).
 */
export const VIDEO_MODELS = ['Veo 3.1 - Fast', 'Veo 3.1 - Lite', 'Veo 3.1 - Quality', 'Omni 1.1 Flash', 'Omni 1.2 Flash'];

export function videoKey(model: string, aspect: '9:16' | '16:9', withEnd: boolean, lengthS = 8, ultra = false): string {
  const fl = withEnd ? '_fl' : '';
  const portrait = aspect === '16:9' ? '' : '_portrait';
  switch (model) {
    case 'Veo 3.1 - Fast':
      if (lengthS < 8 && ultra) return `veo_3_1_i2v_s_fast_${lengthS}s${fl}`;
      return `veo_3_1_i2v_s_fast${portrait}${ultra ? '_ultra' : ''}${fl}`;
    case 'Veo 3.1 - Lite':
      if (lengthS < 8 && ultra) return `veo_3_1_i2v_s_lite_${lengthS}s${fl}`;
      return withEnd ? 'veo_3_1_interpolation_lite' : 'veo_3_1_i2v_lite';
    case 'Veo 3.1 - Quality':
      return `veo_3_1_i2v_s${portrait}${fl}`;
    case 'Omni 1.1 Flash':
      return withEnd ? `omni_flash_i2v_${lengthS}s_first_last` : `abra_i2v_${lengthS}s`;
    case 'Omni 1.2 Flash':
      return withEnd ? `macaron_cookie_i2v_fl_${lengthS}s` : `macaron_cookie_i2v_${lengthS}s`;
  }
  throw new Error(`Flow: no API key known for video model "${model}" (known: ${VIDEO_MODELS.join(', ')}).`);
}

/**
 * Credits a clip costs, as the page's settings showed them (2026-11-17). Flow
 * checks this in the page (its Start button turns into "Insufficient credits"),
 * so the tool checks before sending too. Ultra pays half for Fast and Lite.
 */
export function videoCost(model: string, lengthS = 8, ultra = false): number {
  switch (model) {
    case 'Veo 3.1 - Fast':
      return ultra ? 10 : 20;
    case 'Veo 3.1 - Lite':
      return ultra ? 5 : 10;
    case 'Veo 3.1 - Quality':
      return 100;
    case 'Omni 1.1 Flash':
      return Math.ceil(((ultra ? 10 : 12) * lengthS) / 8);
    case 'Omni 1.2 Flash':
      // 30 for 10 s on Pro (seen); by the second, Ultra not seen yet.
      return Math.ceil(3 * lengthS);
  }
  return 0;
}

function imageKey(model: string): string {
  const key = IMAGE_MODEL_KEYS[currentImageModel(model)];
  if (!key) throw new Error(`Flow: no API key known for image model "${model}" (known: ${Object.keys(IMAGE_MODEL_KEYS).join(', ')}).`);
  return key;
}

// ── Images ──────────────────────────────────────────────────────────────────

/**
 * One image. Returns its URL. Two calls, by model:
 * - ogiZ0b answers when the picture is made (~20–40 s), with its link;
 * - Z9cAtf (Nano Banana 3) answers at once with the media id, polled with
 *   jwpduf / as29s as a clip is (mediaState), ~25 s. Its request is ogiZ0b's
 *   plus quality and size at the end, and its outer call has no "1".
 */
export async function generateImage(
  page: Page,
  args: { prompt: string; aspect: string; model: string; references: Media[] },
  signal?: AbortSignal,
): Promise<string> {
  const project = projectOf(page);
  const key = imageKey(args.model);
  const token = await captcha(page, 'IMAGE_GENERATION');
  const ctx = clientContext(project, token);
  const refs = args.references.length ? args.references.map((m) => [m.id, null, null, null, 1]) : null;
  const request: unknown[] = [null, null, refs, seed(), IMAGE_ASPECT[args.aspect] ?? 2, key, null, ctx, [[[args.prompt]]], null, null, null, uuid(), uuid()];
  if (!POLLED_IMAGE_KEYS.has(key)) {
    const data = await rpc(page, 'ogiZ0b', [null, [request], 1, ctx, [uuid()]]);
    const url = urlIn(data, 'image');
    if (!url) throw new FlowApiError(`Flow: generation failed — the image answer had no picture (${JSON.stringify(data).slice(0, 200)}).`, 'ogiZ0b', null, JSON.stringify(data).slice(0, 500));
    return url;
  }
  request.push(IMAGE_QUALITY, null, null, IMAGE_SIZE);
  const data = await rpc<unknown[]>(page, 'Z9cAtf', [[request], null, ctx, [uuid()]]);
  // [[[<media id>, <project>, …, [<status> at 5][8]…]], …]
  const id = ((data?.[0] as unknown[][])?.[0] as unknown[])?.[0];
  if (typeof id !== 'string') throw new FlowApiError(`Flow: generation failed — the image did not start (${JSON.stringify(data).slice(0, 200)}).`, 'Z9cAtf', null, JSON.stringify(data).slice(0, 500));
  for (const until = Date.now() + IMAGE_POLL_MS; Date.now() < until; ) {
    if (signal?.aborted) throw new Error('Cancelled by user');
    await page.waitForTimeout(3000);
    const state = await mediaState(page, id, 'image');
    if (state.state === 'done') return state.url;
    if (state.state === 'failed') throw new FlowApiError(state.reason.startsWith('Flow:') ? state.reason : `Flow: generation failed — the image ${state.reason}`, 'jwpduf', null, state.reason);
  }
  throw new FlowApiError(`Flow: generation failed — the image was not ready after ${IMAGE_POLL_MS / 60_000} minutes.`, 'jwpduf', null, id);
}

// ── Videos ──────────────────────────────────────────────────────────────────

export interface StartedVideo {
  id: string;
  /** Credits left after the charge, as the answer says. */
  credits: number | null;
}

/** Start one clip from a start frame (eb1hJf) or start + end (nprQif). */
export async function startVideo(page: Page, args: { prompt: string; aspect: '9:16' | '16:9'; model: string; start: Media; end?: Media | null; lengthS: number; ultra: boolean }): Promise<StartedVideo> {
  const project = projectOf(page);
  const key = videoKey(args.model, args.aspect, Boolean(args.end), args.lengthS, args.ultra);
  const token = await captcha(page, 'VIDEO_GENERATION');
  const frame = (m: Media) => [null, m.id, null, null, null, cropFor(m, args.aspect)];
  const clip: unknown[] = [[null, null, [[[args.prompt]]]], key, args.aspect === '16:9' ? 2 : 1, null, frame(args.start)];
  if (args.end) clip.push(frame(args.end));
  clip.push([null, null, null, null, uuid(), uuid()]);
  const rpcid = args.end ? 'nprQif' : 'eb1hJf';
  const data = await rpc<unknown[]>(page, rpcid, [[clip], clientContext(project, token), [uuid(), 1]]);
  // [null, <credits left>, [[<tile>…]], [["<video media id>", …]]]
  const id = ((data?.[3] as unknown[][])?.[0]?.[0] as string) ?? null;
  if (!id) throw new FlowApiError(`Flow: generation failed — the clip did not start (${JSON.stringify(data).slice(0, 200)}).`, rpcid, null, JSON.stringify(data).slice(0, 500));
  return { id, credits: typeof data[1] === 'number' ? data[1] : null };
}

type MediaState = { state: 'running' } | { state: 'done'; url: string } | { state: 'failed'; reason: string };

/** A clip's state: running, done (with its URL) or failed (with Flow's reason). */
export function videoState(page: Page, id: string): Promise<MediaState> {
  return mediaState(page, id, 'video');
}

/** A started clip's or polled image's state; both answer the same jwpduf / as29s calls. */
async function mediaState(page: Page, id: string, kind: 'image' | 'video'): Promise<MediaState> {
  const data = await rpc<unknown[]>(page, 'jwpduf', [null, null, [[id]]]);
  const item = (data?.[2] as unknown[][])?.[0];
  // item[5][8] = [status]: 6 queued, 2 running, 3 done (seen); anything else is a failure.
  const status = ((item?.[5] as unknown[])?.[8] as number[])?.[0];
  if (status === 6 || status === 2 || status === 1 || status === undefined) return { state: 'running' };
  if (status === 3) {
    const full = await rpc(page, 'as29s', [id, null, [1]]);
    const url = urlIn(full, kind);
    if (url) return { state: 'done', url };
    return { state: 'failed', reason: `finished without ${kind === 'image' ? 'an image' : 'a video'} URL (${JSON.stringify(full).slice(0, 200)})` };
  }
  // A refusal can come here, after the start was accepted (seen 2026-11-18: prominent people on
  // an Omni 1.2 clip), so it gets the same message as a refused start; `reason` is the full message.
  const raw = JSON.stringify((item?.[5] as unknown[])?.slice(8) ?? null).slice(0, 200);
  const named = publicReason(item);
  return { state: 'failed', reason: named ? messageFor('jwpduf', named, raw).replace(/\)\.$/, `) ${raw}.`) : `Flow: generation failed — status ${status} ${raw}` };
}

export { urlIn, uuid, seed, clientContext, messageFor };
