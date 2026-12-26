import { readAsDataUri } from '../storage';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import type { VideoProvider, VideoRequest, VideoResult } from './index';
import { withApiSlot } from './apiSlots';
import { ACCOUNT_STATUS, allKeys, apiKey, defaultGrokBase, defaultOpenAiBase, keyBaseUrl, keyChain, keyedFetch } from '../keys';
import { developerClip, type Service } from './flowKey';

/**
 * Video from xAI's Grok Imagine, on three kinds of server. Every one takes the
 * start frame and, where it can, the shot's last frame.
 *
 * 1. Seedvis (a Grok key added with Base URL https://seedvis.com/api/v1; more
 *    such servers: GROK_DEVELOPER_HOSTS). Its own route, as for Flow API keys
 *    (lib/providers/flowKey.ts developerClip):
 *      POST /developer/generations { model: "grok-imagine-video-1.5", image, lastFrame?, mode: "batch-frame",
 *                                    duration: "6s" | "10s" | "15s", aspect_ratio, resolution }
 *      polled until is_final; the clip is outputs[].url.
 *    6/10/15 s, trimmed to the segment at render. Keys on Seedvis go first.
 *
 * 2. xAI's own API (a key without a Base URL) and 3. OpenAI-style proxies
 *    (9router…), which pass xAI's request through:
 *      POST /videos/generations { model, prompt, image: { url }, last_frame?: { url }, duration, aspect_ratio, resolution }
 *      GET  /videos/{request_id} until { status: "done", video: { url } }
 *    A last frame needs grok-imagine-video-1.5 (classic grok-imagine-video
 *    refuses it), so a shot with one is asked of the 1.5 model
 *    (GROK_VIDEO_END_MODEL overrides). A server that refuses that request
 *    (400/404/422: nothing was made) is asked again with the start frame only,
 *    on the usual model, and the drop is logged.
 *
 * When every Seedvis key is refused (no credits, no right to the model, rate
 * limited, signed out) and there are Grok keys on other servers, the clip is
 * made there: nothing was made on Seedvis, so nothing is paid twice. A clip
 * Seedvis took and failed is not retried elsewhere.
 *
 * Frames live on this machine's disk, which no server can fetch: they go
 * inline (data URIs / base64). A locked camera is asked for in words, there
 * being no camera_fixed switch. Grok renders sound with the picture; it is not
 * used (clips are muted under the run's own soundtrack at render).
 */

/**
 * The server a key's calls go to: the Base URL it was added with (a proxy's),
 * else xAI (GROK_VIDEO_BASE_URL overrides). An OpenAI key used for Grok is a
 * proxy's key, so it goes to its own server, else OPENAI_BASE_URL.
 */
function serverOf(key: string): string {
  return keyBaseUrl('GROK_VIDEO_API_KEY', key) ?? (isGrokKey(key) ? defaultGrokBase() : (keyBaseUrl('OPENAI_API_KEY', key) ?? defaultOpenAiBase()));
}

const isGrokKey = (key: string) => allKeys('GROK_VIDEO_API_KEY').includes(key);

/** Servers that speak Seedvis's own route (POST /developer/generations): GROK_DEVELOPER_HOSTS, comma-separated. */
const DEVELOPER_HOSTS = (process.env.GROK_DEVELOPER_HOSTS || 'seedvis.com')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

/** A Grok key whose server is one of DEVELOPER_HOSTS. */
function onDeveloperRoute(key: string): boolean {
  if (!isGrokKey(key)) return false;
  try {
    const host = new URL(serverOf(key)).hostname.toLowerCase();
    return DEVELOPER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** Grok's model on Seedvis: GROK_SEEDVIS_MODEL, else the service's name for it. */
const SEEDVIS_MODEL = process.env.GROK_SEEDVIS_MODEL || 'grok-imagine-video-1.5';
/** The lengths Grok makes on Seedvis. */
const SEEDVIS_LENGTHS = [6, 10, 15] as const;
/** xAI's own API: any whole number of seconds. */
const XAI_LENGTHS = Array.from({ length: 15 }, (_, i) => i + 1);

const SEEDVIS: Service = { env: 'GROK_VIDEO_API_KEY', label: 'Grok (Seedvis)', server: serverOf, only: onDeveloperRoute };

/** The model shown in the provider's name: GROK_VIDEO_MODEL, else the proxies' name for it. */
export const GROK_VIDEO_MODEL = process.env.GROK_VIDEO_MODEL || 'xai/grok-imagine-video';

const isXai = (server: string) => /(^|\.)x\.ai$/i.test(new URL(server).hostname);

/** The model name the server knows: xAI's own API names it without the "xai/" of the proxies. */
function modelFor(server: string): string {
  if (process.env.GROK_VIDEO_MODEL) return process.env.GROK_VIDEO_MODEL;
  return isXai(server) ? GROK_VIDEO_MODEL.replace(/^xai\//, '') : GROK_VIDEO_MODEL;
}

/**
 * The model for a shot with a last frame: GROK_VIDEO_END_MODEL, else the usual
 * one when it is not classic grok-imagine-video (which refuses a last frame),
 * else its 1.5 ("xai/grok-imagine-video" → "xai/grok-imagine-video-1.5").
 */
function endModelFor(server: string): string {
  if (process.env.GROK_VIDEO_END_MODEL) return process.env.GROK_VIDEO_END_MODEL;
  const usual = modelFor(server);
  return /grok-imagine-video$/i.test(usual) ? `${usual}-1.5` : usual;
}

export const GROK_VIDEO_RESOLUTION = process.env.GROK_VIDEO_RESOLUTION || '720p';
const TIMEOUT_MS = Number(process.env.GROK_TIMEOUT_MS ?? 10 * 60 * 1000);
// Polls count against the same 2-per-second limit as submissions.
const POLL_MS = 5000;

export function grokVideoConfigured(): boolean {
  return Boolean(apiKey('GROK_VIDEO_API_KEY') || apiKey('OPENAI_API_KEY'));
}

type Answer = {
  data?: { url?: string }[];
  url?: string;
  video?: { url?: string };
  request_id?: string;
  id?: string;
  status?: string;
  error?: { message?: string } | string;
};

/**
 * xAI allows a team 2 requests a second for this model, polls included; the
 * worker makes four clips at once, and the fourth was refused with 429
 * "resource-exhausted". A refused request did no work and is not billed, so it
 * is retried after a growing pause instead of losing the shot.
 */
const RATE_RETRIES = 8;

/** A key for /videos/generations: any Grok or proxy key that is not on Seedvis's route. */
const offDeveloperRoute = (key: string) => !onDeveloperRoute(key);

/**
 * `path` on the key's own server (serverOf); `body` built for that server (the
 * model name differs). Errors carry the HTTP status.
 */
async function call(path: string, init?: Omit<RequestInit, 'body'> & { body?: (server: string) => string }, pin?: { key?: string }): Promise<Answer> {
  if (!grokVideoConfigured()) throw new Error('GROK_VIDEO_API_KEY is not set: add a Grok key on the Accounts page (xAI, a proxy, or Seedvis with its Base URL).');
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    // The next key when one is refused or rate limited; a started clip is polled on its own key.
    const sent = await keyedFetch(
      ['GROK_VIDEO_API_KEY', 'OPENAI_API_KEY'],
      (k, f) =>
        f(`${serverOf(k)}${path}`, {
          ...init,
          body: init?.body?.(serverOf(k)),
          headers: { Authorization: `Bearer ${k}`, 'content-type': 'application/json', ...(init?.headers ?? {}) },
          signal: requestSignal(TIMEOUT_MS),
        }),
      { pin: pin?.key, only: offDeveloperRoute },
    );
    res = sent.res;
    if (pin && res.ok) pin.key = sent.key;
    if (res.status !== 429 || attempt >= RATE_RETRIES) break;
    await res.text().catch(() => '');
    await new Promise((r) => setTimeout(r, 1200 * (attempt + 1) + Math.random() * 800));
  }
  const text = await res.text();
  let body: Answer = {};
  try {
    body = JSON.parse(text);
  } catch {
    throw Object.assign(new Error(`grok video ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
  }
  if (!res.ok) {
    const msg = typeof body.error === 'string' ? body.error : body.error?.message;
    throw Object.assign(new Error(`grok video ${res.status}: ${(msg ?? text).slice(0, 400)}`), { status: res.status });
  }
  return body;
}

const urlOf = (a: Answer) => a.data?.[0]?.url ?? a.video?.url ?? a.url;
const statusOf = (err: unknown) => (err as { status?: number }).status;

/** The usable Grok keys on Seedvis's route (turned-off and refused keys left out). */
const seedvisKeys = () => keyChain('GROK_VIDEO_API_KEY').filter(onDeveloperRoute);
/** The usable Grok keys on other servers (xAI, proxies). */
const otherGrokKeys = () => keyChain('GROK_VIDEO_API_KEY').filter(offDeveloperRoute);
/** Any Grok key on Seedvis's route, usable now or not: the lengths a run plans with must not flip while one rests. */
const hasSeedvisKey = () => allKeys('GROK_VIDEO_API_KEY').some(onDeveloperRoute);

export class GrokVideoProvider implements VideoProvider {
  readonly name = `grok:${GROK_VIDEO_MODEL}`;

  /**
   * With a Seedvis key 6/10/15 s, and a clip made elsewhere is asked for the
   * same length. Otherwise any whole number of seconds from 1 to 15: a
   * copied shot asks for just what it needs (lib/social/modelFit.ts).
   */
  get supportedLengths(): readonly number[] {
    return hasSeedvisKey() ? SEEDVIS_LENGTHS : XAI_LENGTHS;
  }

  async generate(req: VideoRequest): Promise<VideoResult> {
    throwIfCancelled();
    try {
      // Settings › Pacing › Clips at once per API service.
      return await withApiSlot('grok', () => this.make(req));
    } catch (err) {
      // An aborted request is the user's stop, not a vendor failure.
      if (activeSignal()?.aborted) throw new Cancelled();
      throw err;
    }
  }

  private async make(req: VideoRequest): Promise<VideoResult> {
    if (seedvisKeys().length) {
      try {
        return await developerClip(SEEDVIS, SEEDVIS_MODEL, req, {
          lengths: SEEDVIS_LENGTHS,
          lastFrame: true,
          namesBatchFrame: true,
          extra: { resolution: GROK_VIDEO_RESOLUTION },
        });
      } catch (err) {
        // Nothing was made on Seedvis: no such route, or every key there refused.
        const refused = (err as { noRoute?: boolean }).noRoute || ACCOUNT_STATUS.has(statusOf(err) ?? 0);
        if (!refused || !otherGrokKeys().length) throw err;
        console.warn(`[grok] ${(err as Error).message.slice(0, 160)} — making the clip with a Grok key on another server`);
      }
    }
    return this.videosApi(req);
  }

  /** xAI's own API, or a proxy speaking it. */
  private async videosApi(req: VideoRequest): Promise<VideoResult> {
    const wanted = Math.min(15, Math.max(1, Math.round(req.lengthS)));
    // With a Seedvis key the run planned 6/10/15 s clips: the same length here.
    const duration = hasSeedvisKey() ? (SEEDVIS_LENGTHS.find((l) => l >= wanted) ?? SEEDVIS_LENGTHS[SEEDVIS_LENGTHS.length - 1]) : wanted;
    const prompt = req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt;
    const image = (await readAsDataUri(req.startFrameUrl)) ?? req.startFrameUrl;
    const end = req.endFrameUrl ? ((await readAsDataUri(req.endFrameUrl)) ?? req.endFrameUrl) : null;

    const submit = (withEnd: boolean, pin: { key?: string }) =>
      call(
        '/videos/generations',
        {
          method: 'POST',
          body: (server) =>
            JSON.stringify({
              model: withEnd ? endModelFor(server) : modelFor(server),
              prompt,
              // xAI reads the starter frame from `image: { url }`. A top-level
              // `image_url` is silently ignored: the clip came back text-to-video,
              // a different jersey altogether.
              image: { url: image },
              ...(withEnd ? { last_frame: { url: end } } : {}),
              duration,
              aspect_ratio: req.aspectRatio,
              resolution: GROK_VIDEO_RESOLUTION,
            }),
        },
        pin,
      );

    let pin: { key?: string } = {};
    let answer: Answer;
    try {
      answer = await submit(Boolean(end), pin);
    } catch (err) {
      // The server refused the last frame or the 1.5 model (nothing was made): the start frame alone.
      const s = statusOf(err);
      if (!end || !(s === 400 || s === 404 || s === 422)) throw err;
      console.warn(`[grok] the last frame was refused (${(err as Error).message.slice(0, 160)}); animating from the starter frame only.`);
      pin = {};
      answer = await submit(false, pin);
    }

    // xAI's own API: a request id, polled until the video is there.
    const id = answer.request_id ?? (urlOf(answer) ? undefined : answer.id);
    const deadline = Date.now() + TIMEOUT_MS;
    while (!urlOf(answer) && id) {
      throwIfCancelled();
      if (Date.now() > deadline) throw new Error(`grok video ${id} timed out`);
      if (answer.status && /fail|error|expired/i.test(answer.status)) {
        const msg = typeof answer.error === 'string' ? answer.error : answer.error?.message;
        throw new Error(`grok video ${id} ended as ${answer.status}${msg ? `: ${msg}` : ''}`);
      }
      if (answer.status && /done|complete|succeed/i.test(answer.status)) break; // finished, but with no url we can read

      await new Promise((r) => setTimeout(r, POLL_MS));
      answer = await call(`/videos/${id}`, undefined, pin);
    }

    const url = urlOf(answer);
    if (!url) throw new Error(`grok video: no video in the answer ${JSON.stringify(answer).slice(0, 200)}`);
    // A clip that arrives after the stop is dropped, not saved.
    throwIfCancelled();
    return { videoUrl: url, durationS: duration };
  }
}

/** Whether Grok clips go through Seedvis now (start + last frame, 6/10/15 s): for the model picker. */
export const grokOnSeedvis = (): boolean => hasSeedvisKey();
