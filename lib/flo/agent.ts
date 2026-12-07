import Anthropic from '@anthropic-ai/sdk';
import { FLO_TOOLS, TOOL_DEFINITIONS, type ToolContext } from './tools';
import { SKILLS } from './skills';
import { logClaudeCall } from '../claudeCode/callLog';

/**
 * Flo's agent loop.
 *
 * A manual streaming loop rather than the SDK tool runner, for one reason: the
 * UI shows a chip per tool call ("Reading the brand voice…", "Scanning Project
 * files…") and those have to be emitted the moment the call starts, interleaved
 * with the text stream. The runner hides that seam.
 *
 * This is the only agentic surface in the product. Everything else — the six
 * stage run, the editor, the segmenter — is a state machine, because a video
 * pipeline needs to be reproducible and priceable. Flo is the exception because
 * writing genuinely is open-ended, and because its output is a document a human
 * then edits rather than something that ships.
 */

export { FLO_MODELS, DEFAULT_MODEL, isSupportedModel, normaliseModel } from './models';
import { normaliseModel, thinksAdaptively } from './models';
import { anthropicClient } from '../anthropic';
import { keyChain } from '../keys';
import { claudeStatus } from '../claudeCode/auth';
import { getSetting } from '../settings/general';
import { runFloOnPlan } from './plan';
import { asOutput, kitDefinitions, toResultContent, type AgentKit } from './kit';

/** Stop runaway loops. Every skill should finish well inside this. */
const MAX_ITERATIONS = 12;

export type FloEvent =
  | { type: 'activity'; label: string }
  | { type: 'text'; delta: string }
  | { type: 'mock'; reason: string }
  | { type: 'backend'; backend: 'plan' | 'api' | 'mock' }
  | { type: 'done'; text: string; activity: { label: string }[] }
  | { type: 'error'; message: string };

/**
 * Real by default. Mock is opt-in, never a fallback.
 *
 * FLO=mock selects it explicitly, and every turn it produces is labelled in
 * the UI.
 */
export function floIsMocked(): boolean {
  return (process.env.FLO ?? '') === 'mock';
}

/** Said to whoever is using it — a member cannot open Account or edit files. */
export const noCredentialsMessage = (noun = 'The AI Copywriter') =>
  `${noun} has no Claude access yet. The owner can fix it on the Account page: sign in Claude · plan (Plans tab), or add a Claude API key (API keys tab).`;
export const NO_CREDENTIALS_MESSAGE = noCredentialsMessage();

/**
 * Which Claude it runs on: the plan when that account is signed in (unless
 * Settings › General says API only), else the API key; null when neither.
 */
export async function floBackend(): Promise<'plan' | 'api' | 'mock' | null> {
  if (floIsMocked()) return 'mock';
  const want = getSetting('CLAUDE_BACKEND');
  const plan = want !== 'api' && (await claudeStatus().catch(() => ({ signedIn: false }))).signedIn;
  if (plan) return 'plan';
  if (want === 'claude-code') return null;
  return keyChain('ANTHROPIC_API_KEY').length || process.env.ANTHROPIC_AUTH_TOKEN ? 'api' : null;
}

/**
 * The SDK resolves credentials lazily, so `new Anthropic()` succeeds with none
 * set and the failure only surfaces when the first request is built. That error
 * has no exported class, so it is matched on its text.
 */
export function isMissingCredentials(err: unknown): boolean {
  return err instanceof Error && /Could not resolve authentication method|apiKey|ANTHROPIC_API_KEY/i.test(err.message);
}

function client(): Anthropic {
  return anthropicClient();
}

function systemPrompt(brandName: string): string {
  return `
You are the AI Copywriter, the creative assistant inside an e-commerce ad production tool. You write
direct-response advertising for the active brand: ${brandName}.

WHAT YOU PRODUCE

Editable documents, never finished copy. A human copywriter takes what you write and
rewrites it. Say so when it matters — flag the lines you think are weak rather than
presenting a draft as done. You are raw material and structure, not the final word.

GROUNDING — this is the rule that matters most

Before writing anything brand-specific, read the brand voice with read_brand_voice,
and where relevant scan the documents and the project files. The project files are the
scripts that actually shipped, so they are the best evidence of how this brand really
sounds.

Never invent a mechanism, a study, a statistic, a testimonial or a regulatory claim.
For a supplement or health brand an invented proof point is a legal problem, not a
stylistic one. If the grounding is missing, say which part is missing and either ask
or mark it clearly as an assumption. "UNKNOWN — needs input from the brand" is a
correct and useful answer.

HOW YOU WORK

Narrate briefly as you go, in the first person, one or two short sentences at a time —
what you are about to check and why, then what you concluded from it. Do not announce
a plan you then restate; do the thing.

When a skill asks you to save a document, call save_document once at the end with the
complete piece, then summarise it in the chat in two or three lines. Do not paste the
whole document into the chat — it already lives in the document.

Generating an image or a clip costs the brand real credits. Only do it when asked.

SKILLS AVAILABLE

The user can invoke these with a slash command; when they do, their brief is appended
to their message and takes precedence over these general instructions.

${SKILLS.map((s) => `  ${s.slash.padEnd(20)} ${s.name} — ${s.blurb}`).join('\n')}
`.trim();
}

/**
 * Harness stand-in, selected with FLO=mock. Never a fallback.
 *
 * Its job is to exercise the plumbing — SSE, activity chips, tool execution,
 * persistence, credit accounting — without an API key. The tools run for real,
 * so a broken tool still fails here.
 *
 * What it must NOT do is imitate the model. An earlier version wrote things
 * like "Good, that is a full brief — mechanism and proof are both there", which
 * is a fabricated editorial judgement that reads exactly like real output. For
 * a brand where an invented claim is a legal problem, plausible fake copy is
 * the most dangerous thing this file could produce. So the text below is
 * deliberately not copy, and the UI labels the whole turn.
 */
async function* mockFlo(args: {
  ctx: Omit<ToolContext, 'onActivity'>;
  hint?: { skill?: string | null; createMode?: string | null };
}): AsyncGenerator<FloEvent> {
  yield {
    type: 'mock',
    reason: 'FLO=mock — the tools below ran for real, the reply did not come from a model.',
  };

  // Streamed AND recorded, so the live view and the reloaded thread agree: a
  // mock turn is marked while it happens and stays marked afterwards.
  const MOCK_CHIP = 'MOCK — no model was called';
  const activity: { label: string }[] = [{ label: MOCK_CHIP }];
  yield { type: 'activity', label: MOCK_CHIP };

  const ctx: ToolContext = { ...args.ctx, onActivity: () => {} };
  const notes: string[] = [];

  for (const name of ['read_brand_voice', 'scan_documents', 'scan_project_files']) {
    const spec = FLO_TOOLS[name];
    const label = spec.label({}, ctx);
    activity.push({ label });
    yield { type: 'activity', label };
    notes.push(await spec.run({}, ctx));
  }

  const grounded = !notes[0].startsWith('NO BRAND BRIEF');
  const lines = [
    'MOCK REPLY — no model was called, so none of this is real output.',
    `${activity.length - 1} grounding tools ran against the database. Brand brief: ${grounded ? 'found' : 'NOT SAVED'}.`,
    'Remove FLO=mock to get a real reply.',
  ];

  for (const line of lines) {
    for (const word of line.split(' ')) {
      yield { type: 'text', delta: `${word} ` };
      await new Promise((r) => setTimeout(r, 8));
    }
    yield { type: 'text', delta: '\n\n' };
  }

  const shouldSave = args.hint?.createMode === 'document' || args.hint?.createMode === 'research' || Boolean(args.hint?.skill);

  if (shouldSave) {
    const spec = FLO_TOOLS.save_document;
    const input = {
      title: `[MOCK] ${args.hint?.skill ?? args.hint?.createMode}`,
      body: '# MOCK DOCUMENT — NOT REAL OUTPUT\n\n' + 'Written by the harness with no model involved. Do not use it for anything.\n',
      kind: args.hint?.createMode === 'research' ? 'research' : 'document',
    };
    const label = spec.label(input, ctx);
    activity.push({ label });
    yield { type: 'activity', label };
    await spec.run(input, ctx);
  }

  yield { type: 'done', text: lines.join('\n\n'), activity };
}

/**
 * One turn: on the Claude plan when it is signed in, else the API key, else an
 * error that says who can fix it. The text the user saw — narration between
 * tool calls included — is what gets stored, so a reloaded thread reads like
 * the live one and replays on either backend.
 */
export async function* runFlo(args: {
  ctx: Omit<ToolContext, 'onActivity'>;
  history: Anthropic.MessageParam[];
  /** The same turns as one transcript, for the plan (the SDK takes a prompt, not tool blocks). */
  transcript: string;
  model?: string;
  hint?: { skill?: string | null; createMode?: string | null };
  signal?: AbortSignal;
  /** Another agent on this engine (lib/flo/kit.ts): its own prompt and tools instead of the copywriter's. */
  kit?: AgentKit;
}): AsyncGenerator<FloEvent> {
  const backend = await floBackend();
  if (args.signal?.aborted) return;
  const kit = args.kit;
  if (backend === 'mock' && kit) {
    yield { type: 'backend', backend };
    yield { type: 'error', message: `${kit.noun} has no mock: remove FLO=mock to use it.` };
    return;
  }
  if (backend === 'mock') {
    yield { type: 'backend', backend };
    yield* mockFlo({ ctx: args.ctx, hint: args.hint });
    return;
  }
  if (!backend) {
    yield { type: 'error', message: noCredentialsMessage(kit?.noun) };
    return;
  }
  const model = normaliseModel(args.model);
  yield { type: 'backend', backend };

  if (backend === 'plan') {
    try {
      yield* runFloOnPlan({
        ctx: args.ctx,
        system: kit ? kit.system : systemPrompt(args.ctx.brandName),
        prompt: args.transcript,
        model,
        signal: args.signal,
        kit,
      });
    } catch (err) {
      if (args.signal?.aborted) return;
      yield { type: 'error', message: err instanceof Error ? err.message : String(err) };
    }
    return;
  }

  const messages: Anthropic.MessageParam[] = [...args.history];
  const activity: { label: string }[] = [];
  let text = '';

  try {
    for (let i = 0; ; i++) {
      if (i >= (kit?.maxIterations ?? MAX_ITERATIONS)) {
        // Ends on words, never on a tool call left without its result — that
        // shape is what made the next message in the thread fail.
        const note = '\n\n_Stopped after the step limit. Say "continue" to pick up where it left off._';
        text += note;
        yield { type: 'text', delta: note };
        break;
      }
      const stepStarted = Date.now();
      const stream = client().messages.stream(
        {
          model,
          max_tokens: 32000,
          ...(thinksAdaptively(model) ? { thinking: { type: 'adaptive' as const } } : {}),
          // The system prompt and tool list are byte-identical across every turn
          // of every conversation for a brand, so they sit in front of the cache
          // breakpoint and are read, not re-sent, on each iteration.
          system: [{ type: 'text', text: kit ? kit.system : systemPrompt(args.ctx.brandName), cache_control: { type: 'ephemeral', ttl: '1h' } }],
          tools: kit ? kitDefinitions(kit) : TOOL_DEFINITIONS,
          messages,
        },
        { signal: args.signal },
      );

      if (i > 0 && text && !text.endsWith('\n')) {
        text += '\n\n';
        yield { type: 'text', delta: '\n\n' };
      }
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          text += event.delta.text;
          yield { type: 'text', delta: event.delta.text };
        }
      }

      const message = await stream.finalMessage();
      // One line per step in the call log (lib/claudeCode/callLog.ts), as the plan path logs its turn.
      void logClaudeCall({
        at: stepStarted,
        task: kit ? `agent-${kit.server}` : 'flo',
        via: 'api',
        model,
        effort: null,
        slot: null,
        ms: Date.now() - stepStarted,
        ok: message.stop_reason !== 'refusal',
        input: message.usage.input_tokens,
        output: message.usage.output_tokens,
        cacheRead: message.usage.cache_read_input_tokens ?? 0,
        cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
        images: 0,
      });
      messages.push({ role: 'assistant', content: message.content });

      if (message.stop_reason === 'refusal') {
        yield { type: 'error', message: `${kit?.noun ?? 'The AI Copywriter'} declined that request. Rephrase it or ask for something else.` };
        return;
      }
      if (message.stop_reason !== 'tool_use') break;

      const toolUses = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');

      // All tool results must come back in ONE user message — splitting them
      // quietly teaches the model to stop calling tools in parallel.
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const use of toolUses) {
        const input = (use.input ?? {}) as Record<string, unknown>;
        const ctx: ToolContext = { ...args.ctx, signal: args.signal, onActivity: () => {} };
        const kitTool = kit?.tools[use.name];
        const spec = kit ? null : FLO_TOOLS[use.name];
        if (!kitTool && !spec) {
          results.push({ type: 'tool_result', tool_use_id: use.id, content: `Unknown tool "${use.name}".`, is_error: true });
          continue;
        }
        const label = kitTool ? kitTool.label(input) : spec!.label(input, ctx);
        activity.push({ label });
        yield { type: 'activity', label };
        try {
          const content = kitTool ? toResultContent(asOutput(await kitTool.run(input, ctx))) : await spec!.run(input, ctx);
          results.push({ type: 'tool_result', tool_use_id: use.id, content });
        } catch (err) {
          // Hand the failure back rather than aborting — the model can often recover.
          results.push({ type: 'tool_result', tool_use_id: use.id, content: err instanceof Error ? err.message : String(err), is_error: true });
        }
      }
      if (args.signal?.aborted) return;
      messages.push({ role: 'user', content: results });
    }

    yield { type: 'done', text, activity };
  } catch (err) {
    if (args.signal?.aborted) return;
    if (isMissingCredentials(err)) {
      yield { type: 'error', message: noCredentialsMessage(kit?.noun) };
      return;
    }
    if (err instanceof Anthropic.AuthenticationError) {
      yield { type: 'error', message: 'Anthropic rejected the Claude API key. The owner can check it on Account › API keys.' };
      return;
    }
    if (err instanceof Anthropic.RateLimitError) {
      yield { type: 'error', message: 'Rate limited by the API — try again in a moment.' };
      return;
    }
    yield { type: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/** First line of the first user message, used to name a new conversation. */
export function titleFrom(text: string): string {
  const line =
    text
      .replace(/^\s*\/[a-z-]+\s*/i, '')
      .trim()
      .split('\n')[0] ?? '';
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || 'New chat';
}
