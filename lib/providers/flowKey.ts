import { frameForService } from '../frameHost';
import { readAsDataUri } from '../storage';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import type { VideoProvider, VideoRequest, VideoResult } from './index';
import { withApiSlot } from './apiSlots';
import { apiKey, defaultFlowApiBase, keyBaseUrl, keyedFetch, type EnvName } from '../keys';

/**
 * Google Flow video (Veo / Omni) through a Flow API service bought by key
 * (Accounts › API keys › Google Flow API): no browser, no Flow account of
 * our own. The key goes with the service's Base URL. The service's own shape
 * (seedvis.com, documented in its GET {base}/models answer) comes first:
 *
 *   POST {base}/developer/generations  { model, prompt, image: { data, file_name }, lastFrame?, aspect_ratio, duration: "8s", count: 1 }
 *        → 202 { data: { id, status, is_final, next: { url, after_seconds } } }
 *   GET  {base}/developer/generations/{id}?wait=0   until is_final; the clip is data.outputs[0].url
 *
 * A service without that route (404) is tried OpenAI-style, as the proxies
 * here speak (lib/providers/grok.ts):
 *
 *   POST {base}/videos/generations  { model, prompt, image: { url }, end_image?: { url }, duration, aspect_ratio }
 *   GET  {base}/videos/{id}         until the answer carries the video's url
 *
 * Frames live on this machine's disk, which the service cannot fetch: on the
 * service's own route they go as a link on our VPS (lib/frameHost.ts), else
 * inline (base64), as they do on the OpenAI-style one. Several keys rotate as every API key
 * does (lib/keys.ts keyedFetch): refused / out of credits / rate limited → next.
 * openAiStyleClip is shared with Gemini keys added with a proxy's Base URL (lib/providers/gemini.ts).
 */

/** The models offered in the picker: FLOW_API_VIDEO_MODELS (comma-separated, the service's own names). */
export const FLOW_API_VIDEO_MODELS = (process.env.FLOW_API_VIDEO_MODELS || 'Veo-3.1,Omni-Flash-1.2')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

const TIMEOUT_MS = Number(process.env.FLOW_API_TIMEOUT_MS ?? 10 * 60 * 1000);
const POLL_MS = 5000;
const RATE_RETRIES = 6;

/** The server a key's calls go to: the Base URL it was added with, else FLOW_API_BASE_URL. */
function serverOf(key: string): string {
  const server = keyBaseUrl('FLOW_API_KEY', key) ?? defaultFlowApiBase();
  if (!server) throw new Error('This Google Flow API key has no Base URL: add it again on the Accounts page with its service’s address.');
  return server;
}

export function flowApiConfigured(): boolean {
  return Boolean(apiKey('FLOW_API_KEY'));
}

type Answer = {
  data?: { url?: string }[];
  url?: string;
  video_url?: string;
  video?: { url?: string };
  request_id?: string;
  task_id?: string;
  id?: string;
  status?: string;
  error?: { message?: string } | string;
  message?: string | null;
};

export interface Service {
  /** Whose keys. */
  env: EnvName;
  /** In error messages. */
  label: string;
  /** The server one key's calls go to (…/v1). */
  server: (key: string) => string;
  /** Only these keys (a provider whose keys go to different kinds of server). */
  only?: (key: string) => boolean;
}

async function call<T = Answer>(s: Service, path: string, init: RequestInit | undefined, pin: { key?: string }): Promise<T & Answer> {
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    const sent = await keyedFetch(
      s.env,
      (k, f) =>
        f(`${s.server(k)}${path}`, {
          ...init,
          headers: { Authorization: `Bearer ${k}`, 'content-type': 'application/json', ...(init?.headers ?? {}) },
          signal: requestSignal(TIMEOUT_MS),
        }),
      { pin: pin.key, only: s.only },
    );
    res = sent.res;
    if (res.ok) pin.key = sent.key;
    if (res.status !== 429 || attempt >= RATE_RETRIES) break;
    await res.text().catch(() => '');
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 1000));
  }
  const text = await res.text();
  let body = {} as T & Answer;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${s.label} ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const msg = (typeof body.error === 'string' ? body.error : body.error?.message) ?? body.message;
    throw Object.assign(new Error(`${s.label} ${res.status}: ${(msg ?? text).slice(0, 400)}`), { status: res.status });
  }
  return body;
}

const urlOf = (a: Answer) => a.data?.[0]?.url ?? a.video?.url ?? a.video_url ?? a.url;

/** One clip on an OpenAI-style video API (POST /videos/generations, then GET /videos/{id}). */
export async function openAiStyleClip(s: Service, model: string, req: VideoRequest): Promise<VideoResult> {
  const duration = Math.round(req.lengthS);
  const prompt = req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt;
  const image = (await readAsDataUri(req.startFrameUrl)) ?? req.startFrameUrl;
  const end = req.endFrameUrl ? ((await readAsDataUri(req.endFrameUrl)) ?? req.endFrameUrl) : null;

  const pin: { key?: string } = {};
  let answer = await call(
    s,
    '/videos/generations',
    {
      method: 'POST',
      body: JSON.stringify({
        model,
        prompt,
        image: { url: image },
        ...(end ? { end_image: { url: end } } : {}),
        duration,
        aspect_ratio: req.aspectRatio,
      }),
    },
    pin,
  );

  const id = answer.request_id ?? answer.task_id ?? (urlOf(answer) ? undefined : answer.id);
  const deadline = Date.now() + TIMEOUT_MS;
  while (!urlOf(answer) && id) {
    throwIfCancelled();
    if (Date.now() > deadline) throw new Error(`${s.label} video ${id} timed out`);
    if (answer.status && /fail|error|expired|reject|cancel/i.test(answer.status)) {
      const msg = typeof answer.error === 'string' ? answer.error : answer.error?.message;
      throw new Error(`${s.label} video ${id} ended as ${answer.status}${msg ? `: ${msg}` : ''}`);
    }
    if (answer.status && /done|complete|succeed/i.test(answer.status)) break; // finished, but with no url we can read
    await new Promise((r) => setTimeout(r, POLL_MS));
    answer = await call(s, `/videos/${encodeURIComponent(id)}`, undefined, pin);
  }

  const url = urlOf(answer);
  if (!url) throw new Error(`${s.label} video: no video in the answer ${JSON.stringify(answer).slice(0, 200)}`);
  // A clip that arrives after the stop is dropped, not saved.
  throwIfCancelled();
  return { videoUrl: url, durationS: duration };
}

const FLOW_API: Service = { env: 'FLOW_API_KEY', label: 'Flow API', server: serverOf };

type Generation = {
  id?: string;
  status?: string;
  is_final?: boolean;
  message?: string | null;
  error?: { message?: string } | string;
  next?: { action?: string; url?: string; after_seconds?: number };
  outputs?: { type?: string; url?: string }[];
};

/** Base64 + a file name, as the service takes an inline image. */
function inlineImage(dataUri: string | null, name: string): { data: string; file_name: string } | string | null {
  if (!dataUri) return null;
  const m = /^data:image\/([a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(dataUri);
  if (!m) return dataUri; // an http(s) link: the service fetches it
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  return { data: m[2], file_name: `${name}.${ext}` };
}

/** Seconds the service makes for a model: Veo 4/6/8; Omni (server "basic") 4/6/8/10/15. */
export function flowApiLengths(model: string): number[] {
  return /omni/i.test(model) ? [4, 6, 8, 10, 15] : [4, 6, 8];
}

/** What differs between the models on the service's own route. */
export interface DeveloperOptions {
  /** The clip lengths the model makes, in seconds; the shortest that covers the shot is asked for. */
  lengths: readonly number[];
  /** Whether the model takes a last frame (`lastFrame`). */
  lastFrame: boolean;
  /** Name the mode "batch-frame" when a last frame goes (else the service infers it from the images). */
  namesBatchFrame?: boolean;
  /** More fields of the request, the model's own. */
  extra?: Record<string, unknown>;
}

/** Veo and Omni on the service's own route. */
function flowDeveloperOptions(model: string): DeveloperOptions {
  const omni = /omni/i.test(model);
  return {
    lengths: flowApiLengths(model),
    lastFrame: !omni,
    extra: {
      count: 1,
      // Omni's default server ("lower") makes 15 s clips only; "basic" makes every length.
      ...(omni ? { server: process.env.FLOW_API_OMNI_SERVER || 'basic' } : {}),
    },
  };
}

/**
 * One clip on the service's own route (POST /developer/generations, polled
 * until final). Also Grok's, on a Grok key with this service's Base URL
 * (lib/providers/grok.ts).
 */
export async function developerClip(s: Service, model: string, req: VideoRequest, o: DeveloperOptions): Promise<VideoResult> {
  const lengths = o.lengths;
  const seconds = lengths.find((l) => l >= Math.round(req.lengthS)) ?? lengths[lengths.length - 1];
  const prompt = req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt;
  // A link on our VPS when it can go there (lib/frameHost.ts): the request stays a few KB on a slow line.
  const [image, lastFrame] = await Promise.all([
    frameForService(req.startFrameUrl).then((f) => inlineImage(f, 'start')),
    req.endFrameUrl && o.lastFrame ? frameForService(req.endFrameUrl).then((f) => inlineImage(f, 'end')) : null,
  ]);
  const [w, h] = req.aspectRatio.split(':').map(Number);

  const pin: { key?: string } = {};
  const sent = await call<{ data?: Generation }>(
    s,
    '/developer/generations',
    {
      method: 'POST',
      body: JSON.stringify({
        model,
        prompt,
        image,
        ...(lastFrame ? { ...(o.namesBatchFrame ? { mode: 'batch-frame' } : {}), lastFrame } : {}),
        aspect_ratio: w > h ? '16:9' : '9:16',
        duration: `${seconds}s`,
        ...(o.extra ?? {}),
      }),
    },
    pin,
  ).catch((err) => {
    // This service has no such route: marked, so the caller tries the OpenAI-style one (nothing was made).
    if ((err as { status?: number }).status === 404)
      throw Object.assign(err as Error, { noRoute: true });
    throw err;
  });
  let gen: Generation = sent.data ?? (sent as Generation);
  const id = gen.id;
  if (!id) throw new Error(`${s.label}: no generation id in the answer ${JSON.stringify(sent).slice(0, 200)}`);
  const deadline = Date.now() + TIMEOUT_MS;
  while (!gen.is_final) {
    throwIfCancelled();
    if (Date.now() > deadline) throw new Error(`${s.label} video ${id} timed out`);
    await new Promise((r) => setTimeout(r, Math.max(POLL_MS, (gen.next?.after_seconds ?? 0) * 1000)));
    const polled = await call<{ data?: Generation }>(s, `/developer/generations/${encodeURIComponent(id)}?wait=0`, undefined, pin);
    gen = polled.data ?? (polled as Generation);
  }
  const url = gen.outputs?.find((o) => o.type === 'video' || o.url)?.url;
  if (!url) {
    const msg = (typeof gen.error === 'string' ? gen.error : gen.error?.message) ?? gen.message;
    throw new Error(`${s.label} video ${id} ended as ${gen.status ?? 'final'} with no video${msg ? `: ${msg}` : ''}`);
  }
  // A clip that arrives after the stop is dropped, not saved.
  throwIfCancelled();
  return { videoUrl: url, durationS: seconds };
}

export class FlowKeyVideoProvider implements VideoProvider {
  readonly name: string;
  // Veo makes 4/6/8 s clips; Omni (server "basic") 4/6/8/10/15 s.
  readonly supportedLengths: readonly number[];

  constructor(private readonly model: string = FLOW_API_VIDEO_MODELS[0]) {
    this.name = `flowapi:${model}`;
    this.supportedLengths = flowApiLengths(model);
  }

  async generate(req: VideoRequest): Promise<VideoResult> {
    throwIfCancelled();
    try {
      // Settings › Pacing › Clips at once per API service.
      return await withApiSlot('flowapi', async () => {
        try {
          return await developerClip(FLOW_API, this.model, req, flowDeveloperOptions(this.model));
        } catch (err) {
          // No such route on this service: its video API is OpenAI-style.
          if ((err as { noRoute?: boolean }).noRoute) return openAiStyleClip(FLOW_API, this.model, req);
          throw err;
        }
      });
    } catch (err) {
      // An aborted request is the user's stop, not a vendor failure.
      if (activeSignal()?.aborted) throw new Cancelled();
      throw err;
    }
  }
}
