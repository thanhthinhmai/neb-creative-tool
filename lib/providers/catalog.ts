import { accountUsable, knownAccounts } from '../browser/known';
import { codexStatus } from '../codex/auth';
import { FLOW_IMAGE_MODEL, FLOW_VIDEO_MODEL } from '../browser/flow';
import { currentImageModel } from '../browser/flowApi';
import { GROK_BROWSER_RESOLUTION } from '../browser/grok';
import { FAL_IMAGE_EDIT_MODEL, FAL_VIDEO_MODEL } from './fal';
import { GROK_VIDEO_MODEL, grokOnSeedvis, grokVideoConfigured } from './grok';
import { FLOW_API_VIDEO_MODELS, flowApiConfigured } from './flowKey';
import { GEMINI_VEO_MODELS, geminiConfigured } from './gemini';
import { OPENAI_IMAGE_MODEL, openaiImageConfigured } from './openai';
import { apiKey } from '../keys';
import { getSetting } from '../settings/general';

/**
 * The models a run can pick for its frames and for its clips — what the
 * wizard offers and what POST /api/runs accepts. One list, so the picker never
 * offers something the server refuses.
 *
 * A choice is "vendor" or "vendor:model" (runs.imageProvider / videoProvider):
 *   default                    the environment (IMAGE_PROVIDER / VIDEO_PROVIDER)
 *   flow:<model>, chatgpt,     the user's own plans, from the Accounts page
 *   grokweb
 *   openai, grok, fal          API keys in .env.local
 *
 * Accounts are offered while signed in at the Accounts page's last check,
 * even with their browser closed (lib/browser/known.ts) — read from a file,
 * instantly; never checked, while their browser is open.
 */

export type ModelSource = 'default' | 'account' | 'api';

export interface ModelOption {
  id: string;
  label: string;
  detail: string;
  source: ModelSource;
  available: boolean;
  /** Why it cannot be picked, when it cannot. */
  hint?: string;
}

/** Split a choice into vendor and model ("flow:Veo 3.1 - Fast"). */
export function parseChoice(choice?: string | null): { vendor: string; model: string | null } {
  if (!choice) return { vendor: 'default', model: null };
  const at = choice.indexOf(':');
  return at < 0 ? { vendor: choice, model: null } : { vendor: choice.slice(0, at), model: choice.slice(at + 1) || null };
}

/**
 * Older runs stored a bare "flow" for Flow's default image model, and some a
 * Flow model Flow took away ("flow:Nano Banana Pro[@account]" → Nano Banana 3).
 */
export function normalizeImageChoice(choice?: string | null): string | null {
  if (!choice || choice === 'default') return null;
  if (choice === 'flow') return `flow:${FLOW_IMAGE_MODEL}`;
  const old = /^flow:(.+?)(@[^@]+)?$/.exec(choice);
  return old ? `flow:${currentImageModel(old[1])}${old[2] ?? ''}` : choice;
}

export function normalizeVideoChoice(choice?: string | null): string | null {
  if (!choice || choice === 'default') return null;
  return choice === 'flow' ? `flow:${FLOW_VIDEO_MODEL}` : choice;
}

// The defaults in force: Settings › General, else .env.local (lib/settings/general.ts).
const envImage = () => getSetting('IMAGE_PROVIDER');
const envVideo = () => getSetting('VIDEO_PROVIDER');

/**
 * An account is offered while it is signed in — by the last check on the
 * Accounts page — even with its browser closed: the login is kept in the
 * profile and the worker reopens the browser for the job.
 */
async function account(service: 'flow' | 'chatgpt' | 'grok', name: string): Promise<{ available: boolean; hint: string; note: string }> {
  const { usable, open, known } = await accountUsable(service);
  return {
    available: usable,
    hint: known === false ? `${name} is signed out — sign in on the Accounts page` : `${name} is not connected — connect it on the Accounts page`,
    note: open ? '' : ' · browser closed, opens by itself for the job',
  };
}

/** Flow's image models, as its model menu names them. */
const FLOW_IMAGE_MODELS = [
  { model: 'Nano Banana 3', detail: 'newest, best likeness to reference images · ~25s per frame' },
  { model: 'Nano Banana 2.1', detail: 'newer, faster · ~25s per frame' },
  { model: 'Nano Banana 2 Lite', detail: 'fastest, lighter detail' },
];

/**
 * Flow's video models. Credits are Flow's own figures for one 8s clip at 720p;
 * the same figures, as numbers, size the auto-fix's Flow credit limit
 * (lib/providers/flowCredits.ts) — change both together.
 */
const FLOW_VIDEO_MODELS = [
  { model: 'Veo 3.1 - Fast', detail: 'leaving Dec 5 · start + end frame · 8s clips · ~20 AI credits each' },
  { model: 'Veo 3.1 - Lite', detail: 'start + end frame · 8s clips · ~10 AI credits each' },
  { model: 'Veo 3.1 - Quality', detail: 'leaving Dec 5 · start + end frame · 8s clips · ~100 AI credits each' },
  { model: 'Omni 1.2 Flash', detail: 'newest, stays after Dec 5 · start + end frame · 4/6/8/10s clips · ~3 AI credits per second' },
  { model: 'Omni 1.1 Flash', detail: 'leaving Dec 5 · start + end frame · 4/6/8/10s clips · ~12 AI credits per 8s' },
];

function defaultImage(): { label: string; detail: string } {
  const env = envImage();
  if (env === 'flow') return { label: `${FLOW_IMAGE_MODEL} (Google Flow)`, detail: 'IMAGE_PROVIDER=flow · your Google AI plan' };
  if (env === 'chatgpt') return { label: 'ChatGPT Images', detail: 'IMAGE_PROVIDER=chatgpt · your ChatGPT plan' };
  if (env === 'codex') return { label: 'ChatGPT Images · direct', detail: 'IMAGE_PROVIDER=codex · your ChatGPT plan, no browser' };
  if (env === 'openai') return { label: `OpenAI · ${OPENAI_IMAGE_MODEL}`, detail: 'IMAGE_PROVIDER=openai' };
  if (env === 'fal') return { label: 'Nano Banana (fal)', detail: `IMAGE_PROVIDER=fal · ${FAL_IMAGE_EDIT_MODEL}` };
  return { label: 'Mock images', detail: `IMAGE_PROVIDER=${env} · placeholders, no vendor` };
}

function defaultVideo(): { label: string; detail: string } {
  const env = envVideo();
  if (env === 'flow') return { label: `${FLOW_VIDEO_MODEL} (Google Flow)`, detail: 'VIDEO_PROVIDER=flow · your Google AI plan' };
  if (env === 'grok') return { label: `Grok · ${GROK_VIDEO_MODEL}`, detail: 'VIDEO_PROVIDER=grok' };
  if (env === 'gemini') return { label: `Gemini API · ${GEMINI_VEO_MODELS[0]}`, detail: 'VIDEO_PROVIDER=gemini · Veo by key' };
  if (env === 'flowapi') return { label: `Google Flow API · ${FLOW_API_VIDEO_MODELS[0]}`, detail: 'VIDEO_PROVIDER=flowapi · a Flow API service, by key' };
  if (env === 'grokweb') return { label: 'Grok · browser', detail: 'VIDEO_PROVIDER=grokweb · your Grok plan' };
  if (env === 'fal') return { label: `fal · ${FAL_VIDEO_MODEL}`, detail: 'VIDEO_PROVIDER=fal' };
  return { label: 'Mock clips', detail: `VIDEO_PROVIDER=${env} · placeholders, no vendor` };
}

export async function imageModelOptions(): Promise<ModelOption[]> {
  const [flow, chatgpt, codex] = await Promise.all([account('flow', 'Google Flow'), account('chatgpt', 'ChatGPT'), codexStatus()]);
  const base = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
  return [
    { id: 'default', ...defaultImage(), source: 'default', available: true },
    ...FLOW_IMAGE_MODELS.map((m) => ({
      id: `flow:${m.model}`,
      label: `Google Flow · ${m.model}`,
      detail: `your Google AI plan · ${m.detail}${flow.note}`,
      source: 'account' as const,
      available: flow.available,
      hint: flow.hint,
    })),
    {
      id: 'chatgpt',
      label: 'ChatGPT Images',
      detail: `your ChatGPT plan · reference images attached · ~1 min per frame${chatgpt.note}`,
      source: 'account',
      available: chatgpt.available,
      hint: chatgpt.hint,
    },
    {
      id: 'codex',
      label: 'ChatGPT Images · direct',
      detail: `your ChatGPT plan, no browser · sent straight to ChatGPT (Codex), nothing kept in your chats · several at once${codex.signedIn ? ` · ${codex.email ?? 'signed in'}` : ''}`,
      source: 'account',
      available: codex.signedIn,
      hint: 'Not signed in — Accounts → ChatGPT · direct → Sign in',
    },
    {
      id: 'openai',
      label: `OpenAI · ${OPENAI_IMAGE_MODEL}`,
      detail: base.includes('api.openai.com')
        ? 'official API · reference images via edits · ~1 min per frame'
        : `via ${new URL(base).host} · may ignore reference images · ~1 min per frame`,
      source: 'api',
      available: openaiImageConfigured(),
      hint: 'Not configured — set OPENAI_API_KEY in .env.local',
    },
  ];
}

export async function videoModelOptions(): Promise<ModelOption[]> {
  const [flow, grokweb] = await Promise.all([account('flow', 'Google Flow'), account('grok', 'Grok · browser')]);
  return [
    { id: 'default', ...defaultVideo(), source: 'default', available: true },
    ...FLOW_VIDEO_MODELS.map((m) => ({
      id: `flow:${m.model}`,
      label: `Google Flow · ${m.model}`,
      detail: `your Google AI plan · ${m.detail}${flow.note}`,
      source: 'account' as const,
      available: flow.available,
      hint: flow.hint,
    })),
    {
      id: 'grokweb',
      label: 'Grok · browser',
      detail: `your Grok plan, in its Chrome window · start + last frame · 6/10/15s clips at ${GROK_BROWSER_RESOLUTION}${grokweb.note}`,
      source: 'account',
      available: grokweb.available,
      hint: grokweb.hint,
    },
    ...GEMINI_VEO_MODELS.map((m) => ({
      id: `gemini:${m}`,
      label: `Gemini API · ${m}`,
      detail: 'Veo by your Gemini API key · start + end frame · 4/6/8s clips · billed per second by Google',
      source: 'api' as const,
      available: geminiConfigured(),
      hint: 'Not configured — add a key under Accounts › API keys › Gemini API (Veo)',
    })),
    ...FLOW_API_VIDEO_MODELS.map((m) => ({
      id: `flowapi:${m}`,
      label: `Google Flow API · ${m}`,
      detail: 'a Flow API service, by key · start + end frame · billed by that service',
      source: 'api' as const,
      available: flowApiConfigured(),
      hint: 'Not configured — add a key under Accounts › API keys › Google Flow API',
    })),
    {
      id: 'grok',
      label: `Grok · ${GROK_VIDEO_MODEL}`,
      detail: grokOnSeedvis() ? 'through Seedvis · start + last frame · 6/10/15s clips' : 'start + last frame (grok-imagine-video-1.5; start frame only where the server refuses it)',
      source: 'api',
      available: grokVideoConfigured(),
      hint: 'Not configured — set GROK_VIDEO_API_KEY in .env.local',
    },
    {
      id: 'fal',
      label: `fal · ${FAL_VIDEO_MODEL}`,
      detail: 'start + end frame · billed by fal',
      source: 'api',
      available: Boolean(apiKey('FAL_KEY')),
      hint: 'Not configured — set FAL_KEY in .env.local',
    },
  ];
}

/** Would this run's frames be real images? A real video model cannot animate a mock:// frame. */
export function drawsRealFrames(imageChoice: string | null): boolean {
  return Boolean(imageChoice) || envImage() !== 'mock';
}

/**
 * Why a run cannot use these models, or null when it can: each must be one
 * the picker offers and be ready (a key in .env.local, or an account's Chrome
 * open), and a real video model needs real frames to animate. Choices are
 * normalized (normalizeImageChoice / normalizeVideoChoice) first.
 */
export async function modelChoiceProblem(imageChoice: string | null, videoChoice: string | null): Promise<string | null> {
  for (const [what, choice, list] of [
    ['image', imageChoice, imageModelOptions],
    ['video', videoChoice, videoModelOptions],
  ] as const) {
    if (!choice) continue;
    // "flow:<model>@<account>": the model pinned to one Flow account (lib/providers/browser.ts splitFlowModel).
    const at = choice.startsWith('flow:') ? choice.lastIndexOf('@') : -1;
    const id = at > 0 ? choice.slice(0, at) : choice;
    const option = (await list()).find((o) => o.id === id);
    if (!option) return `unknown ${what} model "${choice}"`;
    if (!option.available) return `${option.label}: ${option.hint}`;
    if (at > 0) {
      const pin = choice.slice(at + 1);
      if (!(await knownAccounts('flow')).some((a) => a.account === pin)) return `${option.label}: there is no Flow account "${pin}" (Accounts page)`;
    }
  }
  if (videoChoice && !drawsRealFrames(imageChoice)) {
    return 'A real video model needs real starter frames: pick an image model too (the default is mock).';
  }
  return null;
}
