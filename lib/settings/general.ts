import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { envFile as envFilePath } from '../paths';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';
import { CLAUDE_MODEL } from '../claudeModel';
import { FLOW_API_VIDEO_MODELS, FLOW_IMAGE_MODELS, FLOW_VIDEO_MODELS, GEMINI_IMAGE_MODELS, GEMINI_VEO_MODELS, OPENAI_IMAGE_MODELS } from '../providers/models';

/**
 * The app's general choices — which service draws images, makes clips, reads
 * the voice, plans — set on Settings › General instead of in .env.local.
 *
 * getSetting(name): the value chosen on the page; else the environment; else
 * the built-in default. Read on every call (the file is cached by its change
 * time), so the app and the worker pick a change up without a restart.
 *
 * One exception keeps the test scripts safe: a value a script put into the
 * environment itself (scripts/e2e*.ts set IMAGE_PROVIDER=mock and so on) —
 * one that differs from .env.local — wins over the page, so a test run never
 * reaches a paid service because of a choice made here.
 *
 * Left in .env.local on purpose: MEDIA_PROVIDERS (the old one-for-all default,
 * still the fallback below) and the test switches MOCK_MEDIA / MOCK_FAST.
 */

export interface SettingOption {
  value: string;
  label: string;
  detail: string;
}

export interface SettingDef {
  name: GeneralSetting;
  label: string;
  about: string;
  options: SettingOption[];
  /** The default when neither the page nor the environment sets it. */
  fallback: () => string;
}

export type GeneralSetting = 'IMAGE_PROVIDER' | 'VIDEO_PROVIDER' | 'TTS_PROVIDER' | 'CLAUDE_BACKEND' | 'CLAUDE_MODEL' | 'CHAT_MODEL' | 'SOCIAL_PIPELINE';

const media = () => process.env.MEDIA_PROVIDERS ?? 'mock';

export const GENERAL_SETTINGS: SettingDef[] = [
  {
    name: 'IMAGE_PROVIDER',
    label: 'Images (default)',
    about: 'Draws frames and stills when a run does not pick its own image model.',
    fallback: media,
    options: [
      { value: 'flow', label: 'Google Flow · Nano Banana', detail: 'your Google AI plan, in its Chrome window' },
      ...FLOW_IMAGE_MODELS.map((m) => ({ value: `flow:${m.model}`, label: `Google Flow · ${m.model}`, detail: `your Google AI plan · ${m.detail}` })),
      { value: 'codex', label: 'ChatGPT · direct', detail: 'your ChatGPT plan, no browser, several at once' },
      { value: 'chatgpt', label: 'ChatGPT · browser', detail: 'your ChatGPT plan, in its Chrome window' },
      { value: 'openai', label: 'OpenAI API', detail: `gpt-image, billed per image (API key) · ${OPENAI_IMAGE_MODELS[0]}` },
      ...OPENAI_IMAGE_MODELS.map((m) => ({ value: `openai:${m}`, label: `OpenAI API · ${m}`, detail: 'billed per image (API key)' })),
      ...GEMINI_IMAGE_MODELS.map((m) => ({ value: `gemini:${m}`, label: `Gemini API · ${m}`, detail: 'Nano Banana by your Google key (Base URL empty) · billed per image by Google' })),
      { value: 'fal', label: 'fal · Nano Banana', detail: 'billed per image (fal key)' },
      { value: 'mock', label: 'Placeholders (test)', detail: 'no service — grey frames, nothing is paid' },
    ],
  },
  {
    name: 'VIDEO_PROVIDER',
    label: 'Video clips (default)',
    about: 'Animates frames into clips when a run does not pick its own video model. Needs a real image service.',
    fallback: media,
    options: [
      { value: 'flow', label: 'Google Flow · Veo', detail: 'your Google AI plan, in its Chrome window' },
      ...FLOW_VIDEO_MODELS.map((m) => ({ value: `flow:${m.model}`, label: `Google Flow · ${m.model}`, detail: `your Google AI plan · ${m.detail}` })),
      { value: 'grokweb', label: 'Grok · browser', detail: 'your Grok plan, in its Chrome window · 6/10/15 s' },
      { value: 'grok', label: 'Grok API', detail: 'Grok Imagine video by key (xAI, a proxy or Seedvis) · any length 1–15 s, billed per second' },
      ...FLOW_API_VIDEO_MODELS.map((m) => ({ value: `flowapi:${m}`, label: `Google Flow API · ${m}`, detail: 'a Flow API service, by key · start + end frame · billed by that service' })),
      ...GEMINI_VEO_MODELS.map((m) => ({ value: `gemini:${m}`, label: `Gemini API · ${m}`, detail: 'Veo by your Gemini API key · start + end frame · 4/6/8 s clips · billed per second by Google' })),
      { value: 'flowapi', label: 'Google Flow API', detail: `a Flow API service, by key · its first model (${FLOW_API_VIDEO_MODELS[0]})` },
      { value: 'gemini', label: 'Gemini API · Veo', detail: `Veo by your Gemini API key · its first model (${GEMINI_VEO_MODELS[0]})` },
      { value: 'fal', label: 'fal', detail: 'start + end frame, billed per second (fal key)' },
      { value: 'mock', label: 'Placeholders (test)', detail: 'no service — nothing is paid' },
    ],
  },
  {
    name: 'TTS_PROVIDER',
    label: 'Voice-over',
    about: 'Reads scripts aloud.',
    fallback: media,
    options: [
      { value: 'elevenlabs', label: 'ElevenLabs', detail: 'the voices in the Voice picker (API key)' },
      { value: 'mock', label: 'Silent timing (test)', detail: 'no audio, only predicted timings' },
    ],
  },
  {
    name: 'CLAUDE_BACKEND',
    label: 'Planner, analysis, QC',
    about: 'Which Claude the planner, Social analysis, prompt fixes and QC run on.',
    fallback: () => 'auto',
    options: [
      { value: 'auto', label: 'Auto', detail: 'Claude · plan when it is signed in, else the API key' },
      { value: 'claude-code', label: 'Claude · plan only', detail: 'always the Pro/Max plan (fails when not signed in)' },
      { value: 'api', label: 'Claude API only', detail: 'always the API key, billed per token' },
    ],
  },
  {
    name: 'CLAUDE_MODEL',
    label: 'Claude model · video',
    about: 'The model the planner, Social analysis, prompt fixes and every QC check use (QC_MODEL in the environment can give QC its own).',
    fallback: () => CLAUDE_MODEL,
    options: [
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5', detail: 'the most careful; on the plan it uses the weekly Opus window' },
      { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', detail: 'faster and cheaper per token; spares the Opus window' },
      { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', detail: 'fastest and cheapest; weakest at judging pictures' },
    ],
  },
  {
    name: 'CHAT_MODEL',
    label: 'Claude model · chats',
    about: 'The model new AI Copywriter chats start on, and the Edit video chat uses. A chat can still switch in its own model menu.',
    fallback: () => CLAUDE_MODEL,
    options: [
      { value: 'claude-opus-5-5', label: 'Claude Opus 5.5', detail: 'the most careful; on the plan it uses the weekly Opus window' },
      { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', detail: 'faster and cheaper per token; spares the Opus window' },
      { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', detail: 'fastest and cheapest; weakest at judging pictures' },
    ],
  },
  {
    name: 'SOCIAL_PIPELINE',
    label: 'How Social draws shots',
    about: 'How a planned Social shot becomes a frame.',
    fallback: () => 'prompt',
    options: [
      { value: 'prompt', label: 'Described', detail: 'Claude writes the picture; drawn with our product photos attached' },
      { value: 'copy', label: 'Copied', detail: 'the reference frame itself is redrawn with our product (fal edit model)' },
    ],
  },
];

const defOf = (name: GeneralSetting) => GENERAL_SETTINGS.find((d) => d.name === name)!;

const storeFile = () => path.join(path.dirname(profileDir('flow')), 'app-settings.json');

type Store = Partial<Record<GeneralSetting, string>>;

function readStore(): Store {
  return readJson<Store>(storeFile(), () => ({}));
}

// .env.local as written in the file — to tell its values from ones a script set at run time.
const envFiles = new Map<string, { mtime: number; values: Record<string, string> }>();
function readEnvValues(file: string): Record<string, string> {
  try {
    const mtime = statSync(file).mtimeMs;
    let cached = envFiles.get(file);
    if (cached?.mtime !== mtime) {
      const values: Record<string, string> = {};
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (m) values[m[1]] = /^['"]/.test(m[2]) ? m[2].replace(/^(['"])(.*)\1$/, '$2') : m[2].replace(/\s+#.*$/, '');
      }
      cached = { mtime, values };
      envFiles.set(file, cached);
    }
    return cached.values;
  } catch {
    return {};
  }
}
// The unpackaged desktop app loads the project's .env.local under its own (APP_ENV_BASE,
// desktop/main.ts childEnv): those values come from a file too, not from a script.
function envLocal(): Record<string, string> {
  const base = process.env.APP_ENV_BASE?.trim();
  return { ...(base ? readEnvValues(base) : {}), ...readEnvValues(envFilePath()) };
}

/** The environment's value, and whether a script set it at run time (not from .env.local). */
function fromEnv(name: GeneralSetting): { value: string | undefined; runtime: boolean } {
  const value = process.env[name] || undefined;
  if (value === undefined) return { value, runtime: false };
  return { value, runtime: envLocal()[name] !== value };
}

const valid = (name: GeneralSetting, v: string | undefined) => Boolean(v && defOf(name).options.some((o) => o.value === v));

/** The value in force. CLAUDE_BACKEND answers 'auto' | 'claude-code' | 'api'. */
export function getSetting(name: GeneralSetting): string {
  return settingSource(name).value;
}

export function settingSource(name: GeneralSetting): { value: string; source: 'here' | 'env' | 'runtime' | 'default'; envValue: string | null } {
  const env = fromEnv(name);
  const norm = (v: string) => (name === 'CLAUDE_BACKEND' ? v.toLowerCase() || 'auto' : v);
  // A script's own override wins: tests never reach a paid service because of the page.
  if (env.value !== undefined && env.runtime) return { value: norm(env.value), source: 'runtime', envValue: env.value };
  let here: string | undefined;
  try {
    here = readStore()[name];
  } catch {
    here = undefined; // unreadable for a moment: the environment decides
  }
  if (valid(name, here)) return { value: here!, source: 'here', envValue: env.value ?? null };
  if (env.value !== undefined) return { value: norm(env.value), source: 'env', envValue: env.value };
  return { value: defOf(name).fallback(), source: 'default', envValue: null };
}

/** Choose a value on the page (null: back to .env.local). Refuses a choice the app cannot run. */
export function setSetting(name: GeneralSetting, value: string | null): void {
  if (!GENERAL_SETTINGS.some((d) => d.name === name)) throw new Error('Unknown setting.');
  if (value !== null && !valid(name, value)) throw new Error(`"${value}" is not a choice for ${defOf(name).label}.`);
  const store = readStore();
  const next: Store = { ...store };
  if (value === null) delete next[name];
  else next[name] = value;
  // Real clips need real frames: a mock image cannot be animated (lib/providers/index.ts).
  const after = (n: GeneralSetting) => (n in next ? next[n]! : settingSourceWithout(n));
  if (after('VIDEO_PROVIDER') !== 'mock' && after('IMAGE_PROVIDER') === 'mock') {
    throw new Error('Video clips need a real image service: choose an image service other than Placeholders first.');
  }
  writeJson(storeFile(), next);
}

/** What a setting would be with nothing chosen on the page. */
function settingSourceWithout(name: GeneralSetting): string {
  const env = fromEnv(name);
  return env.value ?? defOf(name).fallback();
}

/** Everything for the page. */
export function generalSettings() {
  return GENERAL_SETTINGS.map((d) => ({ name: d.name, label: d.label, about: d.about, options: d.options, ...settingSource(d.name) }));
}
