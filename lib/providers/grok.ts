import { readAsDataUri } from '../storage';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import type { VideoProvider, VideoRequest, VideoResult } from './index';
import { withApiSlot } from './apiSlots';
import { allKeys, apiKey, defaultGrokBase, defaultOpenAiBase, keyBaseUrl, keyedFetch } from '../keys';

/**
 * Video from xAI's Grok Imagine, through an OpenAI-style proxy (9router:
 * POST /v1/videos/generations) or xAI's own API.
 *
 * Image-to-video: the starter frame goes as `image: { url }`. Our frames live on
 * this machine's disk, which the proxy cannot fetch, so they are sent inline
 * as data URIs. Grok has no end-frame input — a requested end frame is dropped
 * (and logged), and a locked camera is asked for in words, there being no
 * camera_fixed switch.
 *
 * With an image the request is asynchronous: a request_id comes back, and
 * GET /videos/{id} answers {status: "pending"} until the video is ready. A
 * text-only request through the proxy may answer with the finished video
 * ({ data: [{ url }] }) at once; both are handled.
 *
 * Grok renders sound with the picture. It is not used: clips are muted under
 * the run's own soundtrack at render, as every other provider's are.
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

/** The model shown in the provider's name: GROK_VIDEO_MODEL, else the proxies' name for it. */
export const GROK_VIDEO_MODEL = process.env.GROK_VIDEO_MODEL || 'xai/grok-imagine-video';

/** The model name the server knows: xAI's own API names it without the "xai/" of the proxies. */
function modelFor(server: string): string {
  if (process.env.GROK_VIDEO_MODEL) return process.env.GROK_VIDEO_MODEL;
  return /(^|\.)x\.ai$/i.test(new URL(server).hostname) ? GROK_VIDEO_MODEL.replace(/^xai\//, '') : GROK_VIDEO_MODEL;
}

export const GROK_VIDEO_RESOLUTION = process.env.GROK_VIDEO_RESOLUTION || '720p';
const TIMEOUT_MS = Number(process.env.GROK_TIMEOUT_MS ?? 10 * 60 * 1000);
// Polls count against the same 2-per-second limit as submissions.
const POLL_MS = 5000;

function key(): string {
  const k = apiKey('GROK_VIDEO_API_KEY') || apiKey('OPENAI_API_KEY');
  if (!k) throw new Error('GROK_VIDEO_API_KEY is not set in .env.local (the proxy key, or an xAI key).');
  return k;
}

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

/** `path` on the key's own server (serverOf); `body` built for that server (the model name differs). */
async function call(path: string, init?: Omit<RequestInit, 'body'> & { body?: (server: string) => string }, pin?: { key?: string }): Promise<Answer> {
  key();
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
      pin?.key,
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
    throw new Error(`grok video ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const msg = typeof body.error === 'string' ? body.error : body.error?.message;
    throw new Error(`grok video ${res.status}: ${(msg ?? text).slice(0, 400)}`);
  }
  return body;
}

const urlOf = (a: Answer) => a.data?.[0]?.url ?? a.video?.url ?? a.url;

export class GrokVideoProvider implements VideoProvider {
  readonly name = `grok:${GROK_VIDEO_MODEL}`;
  // Any whole number of seconds from 1 to 15; the domain's lengths all fit.
  readonly supportedLengths = [4, 5, 8] as const;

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
    const duration = Math.min(15, Math.max(1, Math.round(req.lengthS)));
    if (req.endFrameUrl) {
      console.warn('[grok] Grok Imagine has no end-frame input; animating from the starter frame only.');
    }
    const prompt = req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt;
    const image = (await readAsDataUri(req.startFrameUrl)) ?? req.startFrameUrl;

    const pin: { key?: string } = {};
    let answer = await call(
      '/videos/generations',
      {
        method: 'POST',
        body: (server) =>
          JSON.stringify({
          model: modelFor(server),
          prompt,
          // xAI reads the starter frame from `image: { url }`. A top-level
          // `image_url` is silently ignored: the clip came back text-to-video,
          // a different jersey altogether.
          image: { url: image },
          duration,
          aspect_ratio: req.aspectRatio,
          resolution: GROK_VIDEO_RESOLUTION,
        }),
      },
      pin,
    );

    // xAI's own API: a request id, polled until the video is there.
    const id = answer.request_id ?? (urlOf(answer) ? undefined : answer.id);
    const deadline = Date.now() + TIMEOUT_MS;
    while (!urlOf(answer) && id) {
      throwIfCancelled();
      if (Date.now() > deadline) throw new Error(`grok video ${id} timed out`);
      if (answer.status && /fail|error|expired/i.test(answer.status)) throw new Error(`grok video ${id} ended as ${answer.status}`);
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
