import { readAsDataUri, save } from '../storage';
import { activeSignal, Cancelled, requestSignal, throwIfCancelled } from './cancel';
import type { VideoProvider, VideoRequest, VideoResult } from './index';
import { withApiSlot } from './apiSlots';
import { openAiStyleClip } from './flowKey';
import { apiKey, defaultGeminiBase, isGoogleGemini, keyBaseUrl, keyChain, keyedFetch } from '../keys';

/**
 * Veo through the Gemini API, by key (Accounts › API keys › Gemini API (Veo)).
 *
 * A key added without a Base URL is Google's own (AI Studio, AIza…):
 *   POST {base}/v1beta/models/{model}:predictLongRunning
 *        { instances: [{ prompt, image, lastFrame? }], parameters: { aspectRatio, durationSeconds } }
 *   GET  {base}/v1beta/{operation}   until done; the clip is response.generateVideoResponse.generatedSamples[0].video.uri,
 *        downloaded with the key (Google's link needs it) and saved here.
 * A key added with a proxy's Base URL goes OpenAI-style, as the Flow API keys do (openAiStyleClip).
 *
 * Frames go inline (base64). Veo 3.1 makes 4/6/8 s clips at 16:9 or 9:16; a clip with an
 * end frame is asked at 8 s. Google limits Veo per project (requests a minute and a day):
 * a 429 rests that key and the next one is tried (lib/keys.ts keyedFetch).
 */

/** The models offered in the picker: GEMINI_VEO_MODELS (comma-separated, Google's model ids). */
export const GEMINI_VEO_MODELS = (process.env.GEMINI_VEO_MODELS || 'veo-3.1-fast-generate-preview,veo-3.1-generate-preview')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS ?? 10 * 60 * 1000);
const POLL_MS = 8000;

const serverOf = (key: string): string => keyBaseUrl('GEMINI_API_KEY', key) ?? defaultGeminiBase();
const googleKey = (key: string) => isGoogleGemini(serverOf(key));
/** Google's API root without /v1beta (a Base URL may carry it). */
const root = (key: string) => serverOf(key).replace(/\/v1(beta)?$/, '');

export function geminiConfigured(): boolean {
  return Boolean(apiKey('GEMINI_API_KEY'));
}

type Operation = {
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  response?: {
    generateVideoResponse?: {
      generatedSamples?: { video?: { uri?: string } }[];
      raiMediaFilteredReasons?: string[];
    };
  };
};

function inline(dataUri: string | null): { bytesBase64Encoded: string; mimeType: string } | null {
  const m = dataUri ? /^data:([^;]+);base64,([\s\S]*)$/.exec(dataUri) : null;
  return m ? { mimeType: m[1], bytesBase64Encoded: m[2] } : null;
}

async function google(path: string, init: RequestInit | undefined, pin: { key?: string }): Promise<Operation> {
  const sent = await keyedFetch(
    'GEMINI_API_KEY',
    (k, f) =>
      f(`${root(k)}${path}`, {
        ...init,
        headers: { 'x-goog-api-key': k, 'content-type': 'application/json', ...(init?.headers ?? {}) },
        signal: requestSignal(TIMEOUT_MS),
      }),
    { pin: pin.key, only: googleKey },
  );
  if (sent.res.ok) pin.key = sent.key;
  const text = await sent.res.text();
  let body: Operation = {};
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Gemini Veo ${sent.res.status}: ${text.slice(0, 200)}`);
  }
  if (!sent.res.ok) throw new Error(`Gemini Veo ${sent.res.status}: ${(body.error?.message ?? text).slice(0, 400)}`);
  return body;
}

async function googleClip(model: string, req: VideoRequest): Promise<VideoResult> {
  const image = inline(await readAsDataUri(req.startFrameUrl));
  if (!image) throw new Error(`Gemini Veo: the starter frame is not a local image (${req.startFrameUrl})`);
  const last = req.endFrameUrl ? inline(await readAsDataUri(req.endFrameUrl)) : null;
  const durationSeconds = last ? 8 : req.lengthS <= 4 ? 4 : req.lengthS <= 6 ? 6 : 8;
  const [w, h] = req.aspectRatio.split(':').map(Number);
  const aspectRatio = w > h ? '16:9' : '9:16';
  const prompt = req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt;

  const pin: { key?: string } = {};
  let op = await google(
    `/v1beta/models/${encodeURIComponent(model)}:predictLongRunning`,
    {
      method: 'POST',
      body: JSON.stringify({
        instances: [{ prompt, image, ...(last ? { lastFrame: last } : {}) }],
        parameters: { aspectRatio, durationSeconds },
      }),
    },
    pin,
  );
  if (!op.name) throw new Error(`Gemini Veo: no operation in the answer ${JSON.stringify(op).slice(0, 200)}`);
  const name = op.name;
  const deadline = Date.now() + TIMEOUT_MS;
  while (!op.done) {
    throwIfCancelled();
    if (Date.now() > deadline) throw new Error(`Gemini Veo ${name} timed out`);
    await new Promise((r) => setTimeout(r, POLL_MS));
    op = await google(`/v1beta/${name}`, undefined, pin);
  }
  if (op.error) throw new Error(`Gemini Veo: ${op.error.message ?? `error ${op.error.code}`}`);
  const out = op.response?.generateVideoResponse;
  const uri = out?.generatedSamples?.[0]?.video?.uri;
  if (!uri) {
    const why = out?.raiMediaFilteredReasons?.join(' ');
    throw new Error(why ? `Gemini Veo refused the clip: ${why}` : `Gemini Veo: no video in the answer ${JSON.stringify(op).slice(0, 200)}`);
  }
  // Google's link needs the key: downloaded here, on the key that made it.
  const file = await keyedFetch('GEMINI_API_KEY', (k, f) => f(uri, { headers: { 'x-goog-api-key': k }, redirect: 'follow', signal: requestSignal(TIMEOUT_MS) }), {
    pin: pin.key,
  });
  if (!file.res.ok) throw new Error(`Gemini Veo: the clip could not be downloaded (${file.res.status})`);
  const data = Buffer.from(await file.res.arrayBuffer());
  throwIfCancelled();
  const saved = await save({ data, ext: 'mp4', key: `gemini-veo:${name}` });
  return { videoUrl: saved.url, durationS: durationSeconds };
}

export class GeminiVideoProvider implements VideoProvider {
  readonly name: string;
  readonly supportedLengths = [4, 6, 8] as const;

  constructor(private readonly model: string = GEMINI_VEO_MODELS[0]) {
    this.name = `gemini:${model}`;
  }

  async generate(req: VideoRequest): Promise<VideoResult> {
    throwIfCancelled();
    try {
      // Settings › Pacing › Clips at once per API service.
      return await withApiSlot('gemini', () => {
        // The first usable key decides the way: Google's own API, or a proxy's OpenAI-style one.
        const first = keyChain('GEMINI_API_KEY')[0];
        if (!first) throw new Error('GEMINI_API_KEY is not set. Add the key on the Accounts page (+ New account › Gemini API (Veo)).');
        if (googleKey(first)) return googleClip(this.model, req);
        return openAiStyleClip({ env: 'GEMINI_API_KEY', label: 'Gemini Veo', server: serverOf, only: (k) => !googleKey(k) }, this.model, req);
      });
    } catch (err) {
      // An aborted request is the user's stop, not a vendor failure.
      if (activeSignal()?.aborted) throw new Cancelled();
      throw err;
    }
  }
}
