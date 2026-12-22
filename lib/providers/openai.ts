import { retryRateLimited } from './retry';
import { withApiSlot } from './apiSlots';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { save, localPath } from '../storage';
import type { ImageProvider, ImageRequest, ImageResult } from './index';
import { apiKey, apiRoot, defaultOpenAiBase, keyBaseUrl, keyedFetch } from '../keys';

export { apiRoot };

/**
 * Images from an OpenAI-compatible endpoint (the official API, or a proxy that
 * speaks the same protocol — OPENAI_BASE_URL).
 *
 * References go to /images/edits, where the official API reads them. Some
 * proxies do not implement edits (9router answers 500 at once, and silently
 * drops images sent to /generations), so on a failed edit this falls back to
 * text only rather than failing the shot — and says so in the log, because a
 * frame drawn without its references will not match the real packaging or
 * keep the character's face.
 */

/** The server for keys added without a Base URL of their own. */
const BASE = defaultOpenAiBase();
export const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL ?? 'gpt-image-2.5-sunburst';
/**
 * Tried when OPENAI_IMAGE_MODEL fails. A proxy can list a model it cannot yet
 * serve (9router answered cx/gpt-5.6-sol with "requires a newer version of
 * Codex"); falling back keeps the shot instead of losing it. Unset = no fallback.
 */
export const OPENAI_IMAGE_FALLBACK_MODEL = process.env.OPENAI_IMAGE_FALLBACK_MODEL || null;
const QUALITY = process.env.OPENAI_IMAGE_QUALITY ?? 'medium';
/** These models take a minute or more per image; well past fetch defaults. */
const TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS ?? 240_000);

export function openaiImageConfigured(): boolean {
  return Boolean(apiKey('OPENAI_API_KEY'));
}

/**
 * The exact frame shape we render. Current image models take any size whose
 * sides are multiples of 16 (verified: 864x1536, 1008x1792, 720x1280 come back
 * as asked); 1008x1792 is 9:16 and close to the 1080x1920 export. The fixed
 * 2:3 size used before was cropped at the sides to fit 9:16, moving whatever
 * the frame had copied from a reference out of place.
 */
function exactSizeFor(aspect: string): string {
  if (aspect === '1:1') return '1024x1024';
  if (aspect === '16:9') return '1792x1008';
  return '1008x1792';
}

/** The fixed sizes older models (gpt-image-1) and some proxies accept. */
function legacySizeFor(aspect: string): string {
  if (aspect === '1:1') return '1024x1024';
  if (aspect === '16:9') return '1536x1024';
  return '1024x1536';
}

/** Models that refused an exact size once: asked for the legacy size from then on. */
const legacySizeModels = new Set<string>();
const SIZE_REFUSED = /invalid size|size must|unsupported size|size .*not supported|divisible by 16/i;

/** Some proxies ignore `size`; saying it in words is what made one return portrait. */
function orientationHint(aspect: string): string {
  if (aspect === '1:1') return ' Square 1:1 image.';
  if (aspect === '16:9') return ' Horizontal 16:9 landscape image.';
  return ' Vertical 9:16 portrait image.';
}

async function toBlob(url: string): Promise<Blob> {
  const file = localPath(url);
  if (file) return new Blob([await readFile(file)], { type: url.endsWith('.png') ? 'image/png' : 'image/jpeg' });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not read reference ${url} (${res.status})`);
  return new Blob([Buffer.from(await res.arrayBuffer())], { type: res.headers.get('content-type') ?? 'image/jpeg' });
}

async function readImage(res: Response): Promise<Buffer> {
  const text = await res.text();
  let j: { data?: { b64_json?: string; url?: string }[]; error?: { message?: string } } = {};
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`openai image ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`openai image ${res.status}: ${(j.error?.message ?? text).slice(0, 300)}`);
  const item = j.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item?.url) return Buffer.from(await (await fetch(item.url)).arrayBuffer());
  throw new Error('openai image: the response contained no image');
}

export class OpenAIImageProvider implements ImageProvider {
  readonly name: string;

  /** model: one of OPENAI_IMAGE_MODELS (lib/providers/models.ts), picked for the run or on Settings › General. */
  constructor(private readonly model: string = OPENAI_IMAGE_MODEL) {
    this.name = `openai:${model}`;
  }
  readonly maxRefs = 8;

  /** Settings › Pacing › Images at once per API service: every frame, remake and QC redraw shares it. */
  generate(req: ImageRequest): Promise<ImageResult> {
    return withApiSlot('openai-image', () => this.drawWithFallback(req), 'apiImages');
  }

  private async drawWithFallback(req: ImageRequest): Promise<ImageResult> {
    throwIfCancelled();
    try {
      return await retryRateLimited('openai', () => this.drawSized(req, this.model));
    } catch (err) {
      // A stop is not a model failure: no fallback model, no retry.
      if (activeSignal()?.aborted) throw new Cancelled();
      const fallback = OPENAI_IMAGE_FALLBACK_MODEL;
      if (!fallback || fallback === this.model) throw err;
      console.warn(
        `[openai] ${this.model} failed (${(err instanceof Error ? err.message : String(err)).slice(0, 160)}); ` + `drawing with ${fallback} instead.`,
      );
      return retryRateLimited('openai', () => this.drawSized(req, fallback));
    }
  }

  /** The exact frame shape when the model takes it; its fixed sizes when it does not. */
  private async drawSized(req: ImageRequest, model: string): Promise<ImageResult> {
    if (legacySizeModels.has(model)) return this.draw(req, model, legacySizeFor(req.aspectRatio));
    try {
      return await this.draw(req, model, exactSizeFor(req.aspectRatio));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!SIZE_REFUSED.test(message)) throw err;
      legacySizeModels.add(model);
      console.warn(`[openai] ${model} refused ${exactSizeFor(req.aspectRatio)}; using ${legacySizeFor(req.aspectRatio)} (cropped to fit at render).`);
      return this.draw(req, model, legacySizeFor(req.aspectRatio));
    }
  }

  private async draw(req: ImageRequest, model: string, size: string): Promise<ImageResult> {
    if (!apiKey('OPENAI_API_KEY')) throw new Error('OPENAI_API_KEY is not set. Add it on the Accounts page.');
    // The next key when one is refused or out of quota.
    // Each key on its own server (Accounts → Base URL), else the default.
    const openai = (endpoint: string, init: RequestInit) =>
      keyedFetch('OPENAI_API_KEY', (key, f) =>
        f(`${keyBaseUrl('OPENAI_API_KEY', key) ?? BASE}${endpoint}`, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${key}` } }),
      ).then((r) => r.res);
    const prompt = (req.negative ? `${req.prompt}. Avoid: ${req.negative}` : req.prompt) + orientationHint(req.aspectRatio);

    let data: Buffer | null = null;
    const refs = req.referenceUrls ?? [];
    if (refs.length) {
      const form = new FormData();
      form.append('model', model);
      form.append('prompt', prompt);
      form.append('size', size);
      form.append('quality', QUALITY);
      form.append('n', '1');
      for (const [i, url] of refs.entries()) form.append('image[]', await toBlob(url), `ref-${i + 1}.png`);
      const res = await openai('/images/edits', {
        method: 'POST',
        body: form,
        signal: requestSignal(TIMEOUT_MS),
      });
      if (res.ok) {
        data = await readImage(res);
      } else if (res.status >= 500 || res.status === 404 || res.status === 405) {
        // The endpoint is not there (a proxy without edits). Draw from the
        // prompt alone rather than lose the shot.
        console.warn(
          `[openai] /images/edits answered ${res.status}; drawing WITHOUT the ${refs.length} ` +
            `reference image(s). Packaging and faces will not match the references.`,
        );
      } else {
        await readImage(res); // throws with the vendor's message (bad key, bad size, …)
      }
    }

    if (!data) {
      const res = await openai('/images/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt, n: 1, size, quality: QUALITY }),
        signal: requestSignal(TIMEOUT_MS),
      });
      data = await readImage(res);
    }

    // An image that arrives after the stop is dropped, not saved.
    throwIfCancelled();
    const saved = await save({ data, ext: 'png', key: `openai|${randomUUID()}` });
    return { imageUrl: saved.url };
  }
}
