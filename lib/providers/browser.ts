import { randomUUID } from 'node:crypto';
import { activeSignal, Cancelled, throwIfCancelled } from './cancel';
import { localPath, persistRemote, save } from '../storage';
import { FLOW_IMAGE_MODEL, FLOW_VIDEO_MODEL, flowImage, flowPlanLengths, flowVideo } from '../browser/flow';
import { chatgptImage } from '../browser/chatgpt';
import { GROK_BROWSER_LENGTHS, grokVideo } from '../browser/grok';
import { removeFlowImageMark, removeVeoWatermark } from '../render/veoWatermark';
import type { BrowserAccount } from '../browser/chrome';

/**
 * A Flow choice's model, and the one account it is pinned to: "Omni 1.2 Flash@flow-3"
 * (runs.videoProvider "flow:Omni 1.2 Flash@flow-3"). Without "@…" any account may take it.
 */
export function splitFlowModel(model: string): { model: string; pin: BrowserAccount | null } {
  const at = model.lastIndexOf('@');
  return at > 0 ? { model: model.slice(0, at), pin: (model.slice(at + 1) || null) as BrowserAccount | null } : { model, pin: null };
}
import { PROMINENT_PEOPLE, withoutAnyName, withoutNames } from './promptSafety';
import type { ImageProvider, ImageRequest, ImageResult, VideoProvider, VideoRequest, VideoResult } from './index';

/**
 * Generation on the user's own subscriptions, through the signed-in Chrome of
 * each service (lib/browser, the Accounts page): Google Flow for images (Nano
 * Banana) and video (Veo / Omni, start + end frame), ChatGPT for images.
 *
 * Nothing is billed per call here — it is the user's plan — but each service
 * works one job at a time, as a person at that window would (exclusive() in
 * chrome.ts), so a run's shots queue up behind each other.
 */

const FLOW_MAX_REFS = Number(process.env.FLOW_MAX_REFS ?? 3);
const CHATGPT_MAX_REFS = Number(process.env.CHATGPT_MAX_REFS ?? 4);
/** Extra tries for a clip Flow reports as failed (refunded by Flow). */
const FLOW_VIDEO_RETRIES = Number(process.env.FLOW_VIDEO_RETRIES ?? 2);
/** Only a failure Flow reports (and refunds); after a timeout the clip may still be coming, and a second try would pay twice. */
const RETRYABLE = /Flow: generation failed/;

/** A file on this disk for an image URL: the page uploads files, not URLs. */
async function localFile(url: string): Promise<string> {
  const own = localPath(url) ?? localPath(await persistRemote(url, 'png'));
  if (!own) throw new Error(`cannot upload ${url.slice(0, 80)}: not a file on this machine (a mock:// frame?)`);
  return own;
}

/** A stop surfaces as the driver's abort; anything else is the vendor's own error. */
async function cancellable<T>(work: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  throwIfCancelled();
  try {
    return await work(activeSignal());
  } catch (err) {
    if (activeSignal()?.aborted) throw new Cancelled();
    throw err;
  } finally {
    // A result that arrives after the stop is dropped, not saved.
    throwIfCancelled();
  }
}

function promptOf(req: ImageRequest): string {
  return req.negative ? `${req.prompt}. Avoid: ${req.negative}` : req.prompt;
}

export class FlowImageProvider implements ImageProvider {
  readonly name: string;
  readonly maxRefs = FLOW_MAX_REFS;

  private readonly model: string;
  private readonly pin: BrowserAccount | null;

  /** `model` as Flow's model menu names it (FLOW_IMAGE_MODEL when not given), "@account" to pin one account. */
  constructor(choice: string = FLOW_IMAGE_MODEL) {
    this.name = `flow:${choice}`;
    ({ model: this.model, pin: this.pin } = splitFlowModel(choice));
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    const refs = await Promise.all((req.referenceUrls ?? []).slice(0, FLOW_MAX_REFS).map(localFile));
    const out = await cancellable((signal) =>
      flowImage({ prompt: promptOf(req), aspectRatio: req.aspectRatio, referenceFiles: refs, model: this.model, pin: this.pin }, signal),
    );
    // Flow's sparkle out before the frame is used: a video model would animate it with the picture.
    const data = await removeFlowImageMark(out.data, out.ext);
    const saved = await save({ data, ext: out.ext, key: `flow|${randomUUID()}` });
    return { imageUrl: saved.url };
  }
}

export class FlowVideoProvider implements VideoProvider {
  readonly name: string;

  private readonly model: string;
  private readonly pin: BrowserAccount | null;

  /** `model` as Flow's model menu names it (FLOW_VIDEO_MODEL when not given), "@account" to pin one account. */
  constructor(choice: string = FLOW_VIDEO_MODEL) {
    this.name = `flow:${choice}`;
    ({ model: this.model, pin: this.pin } = splitFlowModel(choice));
  }

  /**
   * The lengths a shot is planned with: read each time, from what the Flow
   * accounts in use offered (an Ultra plan makes Veo 3.1 at 4/6/8s, the others
   * 8s only, trimmed to the segment at render). See flowPlanLengths.
   */
  get supportedLengths(): readonly number[] {
    return flowPlanLengths(this.model);
  }

  async generate(req: VideoRequest): Promise<VideoResult> {
    const startFile = await localFile(req.startFrameUrl);
    const endFile = req.endFrameUrl ? await localFile(req.endFrameUrl) : null;
    // Flow has no camera switch; a locked camera is asked for in words.
    let prompt = withoutNames(req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt, req.avoidNames ?? []);
    const make = () =>
      cancellable((signal) =>
        flowVideo({ prompt, aspectRatio: req.aspectRatio, lengthS: req.lengthS, startFile, endFile, model: this.model, pin: this.pin }, signal),
      );
    let scrubbed = false;
    // A clip Flow itself reports as failed is refunded, and these often pass on
    // a second try — Veo makes sound with every clip, and its "Audio generation
    // failed" sank a sewing-machine shot whose picture was fine. Not retried:
    // a policy refusal (it would fail again) or the user's stop.
    let out: Awaited<ReturnType<typeof make>> | null = null;
    for (let attempt = 1; !out; attempt++) {
      try {
        out = await make();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // "Prominent people": a name in the words (the frame still shows it).
        // Refunded; tried once more with every quoted or capitalised word gone —
        // and once more even when there was none: the same name-free prompt
        // was refused and then passed on the next try.
        if (!scrubbed && PROMINENT_PEOPLE.test(message)) {
          scrubbed = true;
          prompt = withoutAnyName(prompt);
          console.warn('[flow] refused as "prominent people" — trying once more without names in the prompt');
          continue;
        }
        if (attempt > FLOW_VIDEO_RETRIES || !RETRYABLE.test(message) || /policy|violat|not allowed/i.test(message)) throw err;
        console.warn(`[flow] ${message.slice(0, 160)} — trying again (${attempt}/${FLOW_VIDEO_RETRIES})`);
      }
    }
    const data = await removeVeoWatermark(out.data, out.ext, this.model);
    const saved = await save({ data, ext: data === out.data ? out.ext : 'mp4', key: `flow|${randomUUID()}` });
    return { videoUrl: saved.url, durationS: out.durationS ?? req.lengthS };
  }
}

/**
 * Grok Imagine on the user's own Grok account, in its Chrome window
 * (lib/browser/grok.ts). Start frame, and the last frame when the shot has
 * one; 6/10/15 s, trimmed to the segment at render. Not retried here: a clip
 * Grok made counts against the account's allowance whether we liked it or not.
 */
export class GrokBrowserVideoProvider implements VideoProvider {
  readonly name = 'grokweb:Grok Imagine';
  readonly supportedLengths: readonly number[] = GROK_BROWSER_LENGTHS;

  async generate(req: VideoRequest): Promise<VideoResult> {
    const startFile = await localFile(req.startFrameUrl);
    const endFile = req.endFrameUrl ? await localFile(req.endFrameUrl) : null;
    const prompt = withoutNames(req.cameraFixed ? `${req.prompt} The camera is locked: no pan, push, zoom or drift.` : req.prompt, req.avoidNames ?? []);
    const out = await cancellable((signal) => grokVideo({ prompt, aspectRatio: req.aspectRatio, lengthS: req.lengthS, startFile, endFile }, signal));
    const saved = await save({ data: out.data, ext: out.ext, key: `grokweb|${randomUUID()}` });
    return { videoUrl: saved.url, durationS: out.durationS };
  }
}

export class ChatGPTImageProvider implements ImageProvider {
  readonly name = 'chatgpt:ChatGPT Images';
  readonly maxRefs = CHATGPT_MAX_REFS;

  async generate(req: ImageRequest): Promise<ImageResult> {
    const refs = await Promise.all((req.referenceUrls ?? []).slice(0, CHATGPT_MAX_REFS).map(localFile));
    const out = await cancellable((signal) =>
      chatgptImage({ prompt: promptOf(req), aspectRatio: req.aspectRatio, referenceFiles: refs }, signal),
    );
    const saved = await save({ data: out.data, ext: out.ext, key: `chatgpt|${randomUUID()}` });
    return { imageUrl: saved.url };
  }
}
