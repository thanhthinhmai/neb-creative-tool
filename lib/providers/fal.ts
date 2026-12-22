import { retryRateLimited } from './retry';
import { withApiSlot } from './apiSlots';
import { activeSignal, Cancelled, throwIfCancelled } from './cancel';
import type { ImageProvider, ImageRequest, ImageResult, VideoProvider, VideoRequest, VideoResult } from './index';
import { readAsDataUri } from '../storage';
import { apiKey, keyedFetch } from '../keys';

/**
 * fal.ai adapters.
 *
 * fal fronts several image and video models behind one queue API, which is
 * exactly what this pipeline wants: the vendor question ("Kling or Veo or
 * Seedance this month?") becomes a model-id string, not a rewrite.
 *
 * API shape, verified against the LIVE api (not just the docs):
 *   POST https://queue.fal.run/{model}                  -> { request_id, ... }
 *   GET  https://queue.fal.run/{app}/requests/{id}/status -> IN_QUEUE | IN_PROGRESS | COMPLETED
 *   GET  https://queue.fal.run/{app}/requests/{id}        -> model-specific output
 *
 * Note {model} on submit but {app} afterwards, and that they are NOT the same
 * string whenever a model has a route: `fal-ai/nano-banana/edit` submits to the
 * full path, but every follow-up call must drop `/edit` or fal answers 405 with
 * an empty body. Both models this pipeline uses have a route, so getting this
 * wrong breaks identity continuity AND video — while a plain model like
 * `fal-ai/nano-banana` keeps working, which is what made it look like an auth
 * or schema problem rather than a URL one.
 *
 * Auth is `Authorization: Key <FAL_KEY>` — note "Key", not "Bearer".
 */

const QUEUE = 'https://queue.fal.run';

export const FAL_IMAGE_MODEL = process.env.FAL_IMAGE_MODEL ?? 'fal-ai/nano-banana';
export const FAL_IMAGE_EDIT_MODEL = process.env.FAL_IMAGE_EDIT_MODEL ?? 'fal-ai/nano-banana/edit';
/**
 * Social's copied shots: the reference frame redrawn with another product in
 * it. The default edit model kept the reference's product (a cream Dodgers
 * jersey stayed cream with a Dodgers patch); this one swaps it cleanly.
 */
export const FAL_REPLICA_IMAGE_MODEL = process.env.FAL_REPLICA_IMAGE_MODEL ?? 'fal-ai/nano-banana-pro/edit';
/** Read once here so the adapter and the price sheet cannot disagree. */
export const FAL_VIDEO_RESOLUTION = process.env.FAL_VIDEO_RESOLUTION ?? '1080p';
export const FAL_VIDEO_MODEL = process.env.FAL_VIDEO_MODEL ?? 'bytedance/seedance-2.0/image-to-video';

/** How long we will wait for one generation before giving up. */
const TIMEOUT_MS = Number(process.env.FAL_TIMEOUT_MS ?? 10 * 60 * 1000);
const POLL_MS = Number(process.env.FAL_POLL_MS ?? 2000);

export class FalError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'FalError';
  }
}

function falKey(): string {
  const key = apiKey('FAL_KEY');
  if (!key) {
    throw new FalError('FAL_KEY is not set. Get one at fal.ai/dashboard/keys and put it in .env.local.');
  }
  return key;
}

/**
 * The human part of a fal error, short.
 *
 * fal's validation errors echo the whole request back under `input` — which
 * includes every reference image as a base64 data URI. Stringifying `detail`
 * whole made a 400KB error message: stored on the segment, shown on the review
 * page, logged by the worker. Only each entry's type and message are kept.
 */
function describeFalError(body: unknown, text: string): string {
  const detail = typeof body === 'object' && body && 'detail' in body ? (body as { detail: unknown }).detail : null;
  let out: string;
  if (Array.isArray(detail)) {
    out = detail
      .map((d: { type?: string; msg?: string }) => [d?.type, d?.msg].filter(Boolean).join(': '))
      .filter(Boolean)
      .join(' | ');
  } else if (typeof detail === 'string') {
    out = detail;
  } else {
    out = detail ? JSON.stringify(detail) : text;
  }
  return out.replace(/data:[^"'\s]{64,}/g, 'data:…').slice(0, 500);
}

/**
 * A fal request. Without `pin`, the next fal key takes it when one is refused
 * or out of balance; a queued job is polled with the key that submitted it.
 */
async function falFetch(url: string, init?: RequestInit, pin?: string, used?: (key: string) => void): Promise<unknown> {
  falKey();
  const { res, key } = await keyedFetch(
    'FAL_KEY',
    (k, f) =>
      f(url, {
        ...init,
        headers: {
          Authorization: `Key ${k}`,
          'content-type': 'application/json',
          ...(init?.headers ?? {}),
        },
      }),
    pin,
  );
  used?.(key);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep the raw text — fal returns HTML on some gateway errors */
  }
  if (!res.ok) {
    throw new FalError(`fal ${res.status}: ${describeFalError(body, text)}`, res.status, body);
  }
  return body;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * The app a model belongs to: `owner/app`, with any route dropped.
 *
 *   fal-ai/nano-banana                     -> fal-ai/nano-banana
 *   fal-ai/nano-banana/edit                -> fal-ai/nano-banana
 *   bytedance/seedance-2.0/image-to-video  -> bytedance/seedance-2.0
 *
 * Submitting uses the full model path; everything after it is addressed by app.
 */
/**
 * Make a URL something fal can actually read.
 *
 * Our own files live under `/generated/...`, a path only this machine serves —
 * fal runs on fal's servers and cannot fetch localhost. Verified live: fal
 * accepts a base64 data URI wherever it takes an image URL, and honours it as a
 * reference, so the bytes ride along inside the request.
 *
 * Anything else (a fal URL from a previous step, an https URL) passes through.
 */
async function reachable(url: string): Promise<string> {
  return (await readAsDataUri(url)) ?? url;
}

export function appOf(model: string): string {
  return model.split('/').slice(0, 2).join('/');
}

/**
 * Submit, poll, collect. One request in, one result out.
 *
 * Deliberately does NOT retry a failed generation. A retry here would silently
 * double the vendor bill for one user action, and the pipeline already has a
 * user-facing, priced retry: the regenerate ladder.
 */
async function runOnQueue<T>(model: string, input: Record<string, unknown>): Promise<T> {
  const app = appOf(model);
  throwIfCancelled();

  // A submit refused for going too fast did nothing and is not billed.
  let key: string | undefined;
  const submitted = (await retryRateLimited('fal', () =>
    falFetch(
      `${QUEUE}/${model}`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      undefined,
      (k) => (key = k),
    ),
  )) as { request_id?: string };

  const id = submitted?.request_id;
  if (!id) throw new FalError('fal did not return a request_id', undefined, submitted);

  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    // Stopped by the user: ask fal to drop it (not billed if it had not
    // started), and stop waiting.
    if (activeSignal()?.aborted) {
      await falFetch(`${QUEUE}/${app}/requests/${id}/cancel`, { method: 'PUT' }, key).catch(() => null);
      throw new Cancelled();
    }
    if (Date.now() > deadline) {
      // Best-effort cancel so we are not billed for work nobody will collect.
      await falFetch(`${QUEUE}/${app}/requests/${id}/cancel`, { method: 'PUT' }, key).catch(() => null);
      throw new FalError(`fal request ${id} timed out after ${Math.round(TIMEOUT_MS / 1000)}s`);
    }

    const status = (await retryRateLimited('fal', () => falFetch(`${QUEUE}/${app}/requests/${id}/status`, undefined, key))) as {
      status?: string;
      error?: unknown;
    };

    if (status?.status === 'COMPLETED') {
      const result = (await falFetch(`${QUEUE}/${app}/requests/${id}`, undefined, key)) as T;
      // A result that arrives after the stop is dropped, not saved.
      throwIfCancelled();
      return result;
    }
    if (status?.status && !['IN_QUEUE', 'IN_PROGRESS'].includes(status.status)) {
      throw new FalError(`fal request ${id} ended as ${status.status}`, undefined, status);
    }
    await sleep(POLL_MS);
  }
}

// ── Images ───────────────────────────────────────────────────────────────────

interface NanoBananaOutput {
  images?: { url?: string }[];
}

/** Both nano-banana endpoints accept the same ratios we expose in the wizard. */
function imageAspect(ratio: string): string {
  return ['21:9', '16:9', '3:2', '4:3', '5:4', '1:1', '4:5', '3:4', '2:3', '9:16'].includes(ratio) ? ratio : '9:16';
}

export class FalImageProvider implements ImageProvider {
  readonly name: string;
  private readonly editModel: string;
  readonly maxRefs: number;

  /**
   * editModel: another edit model for one kind of shot. Social's copied shots
   * use a stronger one — the cheap edit model kept the reference's product
   * where it should have swapped it (a cream jersey stayed cream).
   */
  constructor(opts: { editModel?: string; maxRefs?: number } = {}) {
    this.editModel = opts.editModel ?? FAL_IMAGE_EDIT_MODEL;
    this.maxRefs = opts.maxRefs ?? 3;
    this.name = `fal:${opts.editModel ?? FAL_IMAGE_MODEL}`;
  }

  /** Settings › Pacing › Images at once per API service. */
  generate(req: ImageRequest): Promise<ImageResult> {
    return withApiSlot('fal-image', () => this.draw(req), 'apiImages');
  }

  private async draw(req: ImageRequest): Promise<ImageResult> {
    const refs = (req.referenceUrls ?? []).filter(Boolean).slice(0, this.maxRefs);

    // With reference images this becomes an EDIT call, which is how identity
    // continuity actually works: the previous good frame is handed forward as
    // a reference rather than described in words.
    const useEdit = refs.length > 0;
    const model = useEdit ? this.editModel : FAL_IMAGE_MODEL;

    const input: Record<string, unknown> = {
      prompt: req.negative ? `${req.prompt}. Avoid: ${req.negative}` : req.prompt,
      num_images: 1,
      output_format: 'jpeg',
      aspect_ratio: imageAspect(req.aspectRatio),
    };
    if (useEdit) input.image_urls = await Promise.all(refs.map(reachable));
    if (req.seed !== undefined) input.seed = req.seed;

    const out = await runOnQueue<NanoBananaOutput>(model, input);
    const url = out?.images?.[0]?.url;
    if (!url) throw new FalError('fal returned no image url', undefined, out);
    return { imageUrl: url };
  }
}

// ── Video ────────────────────────────────────────────────────────────────────

interface SeedanceOutput {
  video?: { url?: string };
}

/**
 * Seedance accepts 4-15 seconds. Our domain uses 3/5/8 because those are the
 * lengths the pricing model was fitted to — so a 3s request is clamped up to 4
 * and the ACTUAL duration is reported back. Anything that cares about cost must
 * read the returned duration, not the requested one.
 */
const VIDEO_MIN_S = 4;
const VIDEO_MAX_S = 15;

export class FalVideoProvider implements VideoProvider {
  readonly name = `fal:${FAL_VIDEO_MODEL}`;
  readonly supportedLengths = [4, 5, 8] as const;

  async generate(req: VideoRequest): Promise<VideoResult> {
    // Settings › Pacing › Clips at once per API service.
    return withApiSlot('fal', () => this.make(req));
  }

  private async make(req: VideoRequest): Promise<VideoResult> {
    const duration = Math.min(VIDEO_MAX_S, Math.max(VIDEO_MIN_S, Math.round(req.lengthS)));

    const input: Record<string, unknown> = {
      prompt: req.prompt,
      image_url: await reachable(req.startFrameUrl),
      resolution: FAL_VIDEO_RESOLUTION,
      // fal renders this field as an enum ("auto" or 4-15), so it goes as a string.
      duration: String(duration),
      aspect_ratio: req.aspectRatio,
      // Defaults to TRUE on this model. These clips are B-roll over a fixed
      // voiceover — vendor audio would both cost more and fight the narration.
      generate_audio: false,
    };
    if (req.endFrameUrl) input.end_image_url = await reachable(req.endFrameUrl);
    // A still camera enforced by the model, for styles whose look needs one.
    // Prompt wording alone ("no camera movement") was routinely ignored.
    if (req.cameraFixed) input.camera_fixed = true;

    // One retry for a vendor timeout only. A request stuck in fal's queue for
    // ten minutes is a queue problem, not a problem with this shot, and a
    // second submission usually goes straight through; the stuck one was
    // cancelled on the way out of runOnQueue, so it is not billed twice.
    // Any other error (bad input, safety) is not retried — it would fail again.
    let out: SeedanceOutput;
    try {
      out = await runOnQueue<SeedanceOutput>(FAL_VIDEO_MODEL, input);
    } catch (err) {
      if (!(err instanceof FalError) || !/timed out/.test(err.message)) throw err;
      console.warn(`[fal] ${err.message} — retrying once`);
      out = await runOnQueue<SeedanceOutput>(FAL_VIDEO_MODEL, input);
    }
    const url = out?.video?.url;
    if (!url) throw new FalError('fal returned no video url', undefined, out);
    return { videoUrl: url, durationS: duration };
  }
}

// ── Video edit (Social: the reference video itself, with our product in it) ──

export const FAL_VIDEO_EDIT_MODEL = process.env.FAL_VIDEO_EDIT_MODEL ?? 'fal-ai/kling-video/o1/video-to-video/edit';

/**
 * Put one of our files on fal's CDN. Images ride inside the request as data
 * URIs (reachable), but a video is too large for that: it is uploaded once and
 * passed by URL. Two steps — fal hands back a signed upload URL and the file's
 * public URL, then the bytes are PUT to the former.
 */
export async function uploadToFal(file: string, contentType: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  const init = (await falFetch('https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
    method: 'POST',
    body: JSON.stringify({ content_type: contentType, file_name: path.basename(file) }),
  })) as { upload_url?: string; file_url?: string };
  if (!init?.upload_url || !init.file_url) throw new FalError('fal storage did not return an upload URL', undefined, init);
  const res = await fetch(init.upload_url, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: new Uint8Array(await readFile(file)),
  });
  if (!res.ok) throw new FalError(`fal storage upload ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
  return init.file_url;
}

interface VideoEditOutput {
  video?: { url?: string };
}

/**
 * Edit a video in place: the same motion, timing and camera, with what the
 * prompt asks changed. The product goes in as an element — a frontal photo
 * plus up to three other views — named @Element1 in the prompt. Billed per
 * second of output (FAL_VIDEO_EDIT_MODEL, $0.168/s for Kling O1 edit).
 */
export async function editVideo(req: {
  videoFile: string;
  prompt: string;
  /** The product, when the edit puts one in; a plain edit ("make the table white") has none. */
  element?: { frontalUrl: string; referenceUrls: string[] } | null;
  /** Close views of details, named @Image1, @Image2… in the prompt. With the element, at most 4 in all. */
  imageUrls?: string[];
  keepAudio?: boolean;
}): Promise<{ videoUrl: string }> {
  const input: Record<string, unknown> = {
    prompt: req.prompt,
    video_url: await uploadToFal(req.videoFile, 'video/mp4'),
    keep_audio: req.keepAudio ?? false,
    ...(req.imageUrls?.length ? { image_urls: await Promise.all(req.imageUrls.slice(0, 3).map(reachable)) } : {}),
    ...(req.element
      ? {
          elements: [
            {
              frontal_image_url: await reachable(req.element.frontalUrl),
              reference_image_urls: await Promise.all(req.element.referenceUrls.slice(0, 3).map(reachable)),
            },
          ],
        }
      : {}),
  };
  const out = await runOnQueue<VideoEditOutput>(FAL_VIDEO_EDIT_MODEL, input);
  const url = out?.video?.url;
  if (!url) throw new FalError('fal returned no video url', undefined, out);
  return { videoUrl: url };
}
