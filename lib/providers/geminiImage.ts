import { randomUUID } from 'node:crypto';
import { readAsDataUri, save } from '../storage';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import type { ImageProvider, ImageRequest, ImageResult } from './index';
import { withApiSlot } from './apiSlots';
import { fitAspect } from './codex';
import { GEMINI_IMAGE_MODELS } from './models';
import { apiKey, defaultGeminiBase, isGoogleGemini, keyBaseUrl, keyedFetch } from '../keys';

/**
 * Images from Google's own API (Nano Banana) with a real Gemini API key — the key under
 * Accounts › API keys › Gemini API, on Google's server. A separate way from Google Flow
 * (the Flow account in its Chrome window) and from the Google Flow API service.
 *
 *   POST {google}/v1beta/models/{model}:generateContent
 *        { contents: [{ parts: [reference images…, { text }] }],
 *          generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio } } }
 *   → candidates[0].content.parts[].inlineData { mimeType, data }
 *
 * Keys added with a proxy's Base URL are skipped (they speak another shape). Several Google
 * keys rotate as every API key does (lib/keys.ts keyedFetch). Settings › Pacing › Images at
 * once per API service bounds the calls (service gemini-image).
 */

const TIMEOUT_MS = Number(process.env.GEMINI_IMAGE_TIMEOUT_MS ?? 240_000);
/** References sent per image: the frame being recreated and the product photos. */
const MAX_REFS = Number(process.env.GEMINI_IMAGE_MAX_REFS ?? 6);
/** The aspect ratios the image models take. */
const RATIOS = new Set(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);

const serverOf = (key: string): string => keyBaseUrl('GEMINI_API_KEY', key) ?? defaultGeminiBase();
const googleKey = (key: string) => isGoogleGemini(serverOf(key));
const root = (key: string) => serverOf(key).replace(/\/v1(beta)?$/, '');

export function geminiImageConfigured(): boolean {
  return Boolean(apiKey('GEMINI_API_KEY'));
}

type Part = { text?: string; inlineData?: { mimeType?: string; data?: string } };
type Answer = {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string };
};

function inline(dataUri: string | null): { inlineData: { mimeType: string; data: string } } | null {
  const m = dataUri ? /^data:([^;]+);base64,([\s\S]*)$/.exec(dataUri) : null;
  return m ? { inlineData: { mimeType: m[1], data: m[2] } } : null;
}

export class GeminiImageProvider implements ImageProvider {
  readonly name: string;
  readonly maxRefs = MAX_REFS;

  constructor(private readonly model: string = GEMINI_IMAGE_MODELS[0]) {
    this.name = `gemini:${model}`;
  }

  generate(req: ImageRequest): Promise<ImageResult> {
    return withApiSlot('gemini-image', () => this.draw(req), 'apiImages');
  }

  private async draw(req: ImageRequest): Promise<ImageResult> {
    throwIfCancelled();
    const refs = (await Promise.all((req.referenceUrls ?? []).slice(0, MAX_REFS).map(async (u) => inline(await readAsDataUri(u))))).filter(
      (p): p is NonNullable<typeof p> => Boolean(p),
    );
    const text = req.negative ? `${req.prompt}\n\nAvoid: ${req.negative}` : req.prompt;
    const body = {
      contents: [{ role: 'user', parts: [...refs, { text }] }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        ...(RATIOS.has(req.aspectRatio) ? { imageConfig: { aspectRatio: req.aspectRatio } } : {}),
      },
    };
    try {
      const sent = await keyedFetch(
        'GEMINI_API_KEY',
        (k, f) =>
          f(`${root(k)}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
            method: 'POST',
            headers: { 'x-goog-api-key': k, 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: requestSignal(TIMEOUT_MS),
          }),
        { only: googleKey },
      );
      const raw = await sent.res.text();
      let answer: Answer = {};
      try {
        answer = JSON.parse(raw);
      } catch {
        throw new Error(`Gemini image ${sent.res.status}: ${raw.slice(0, 200)}`);
      }
      if (!sent.res.ok) {
        const why = answer.error?.message ?? raw;
        if (sent.res.status === 404) throw new Error(`Gemini image: Google has no model "${this.model}" for this key — set GEMINI_IMAGE_MODELS to the ones it offers. (${why.slice(0, 200)})`);
        throw new Error(`Gemini image ${sent.res.status}: ${why.slice(0, 400)}`);
      }
      const part = answer.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      if (!part?.inlineData?.data) {
        const why = answer.promptFeedback?.blockReason ?? answer.candidates?.[0]?.finishReason;
        const said = answer.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
        throw new Error(`Gemini image: no picture in the answer${why ? ` (${why})` : ''}${said ? `: ${said.slice(0, 200)}` : ''}`);
      }
      throwIfCancelled();
      const drawn = Buffer.from(part.inlineData.data, 'base64');
      const data = await fitAspect(drawn, req.aspectRatio);
      // fitAspect hands back a PNG when it trims, else the bytes as drawn.
      const ext = data !== drawn || /png/.test(part.inlineData.mimeType ?? '') ? 'png' : 'jpg';
      const saved = await save({ data, ext, key: `gemini-image|${this.model}|${randomUUID()}` });
      return { imageUrl: saved.url };
    } catch (err) {
      if (activeSignal()?.aborted) throw new Cancelled();
      throw err;
    }
  }
}
