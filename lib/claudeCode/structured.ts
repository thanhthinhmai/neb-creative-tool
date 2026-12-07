import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { markNeedsLogin, noteFailure, noteStart, noteSuccess, orderOrWait, restNow } from '../accounts/health';
import { applyPriority } from '../accounts/priority';
import { claudeEnv, claudeExe, claudeId, claudeSlots, claudeStatus, forgetClaudeStatus } from './auth';
import { ensureFresh } from './fresh';
import { claudeFamily, claudeOrder, noteClaudeLimit, noteClaudeRateLimit } from './usage';
import { logSwitch } from '../accounts/events';
import { getSetting } from '../settings/general';
import { countImages, logClaudeCall } from './callLog';
import { BASE_TURN, baseSession, dropSession, forgetBase, forkCacheOn, forkTurn } from './forkCache';

/**
 * Claude on the user's Claude plan (Pro/Max) instead of an API key — the
 * Claude counterpart of "ChatGPT · direct" (lib/codex).
 *
 * Unlike Codex, the login is not copied into this app: Anthropic only allows
 * a Claude plan to be used through Claude Code itself, so the request goes
 * through the Claude Agent SDK, which runs Claude Code with the app's own
 * sign-in (Accounts → Claude · plan, lib/claudeCode/auth.ts). No tools, no
 * project settings, nothing saved: one turn, the answer held to the JSON
 * schema. Usage counts against the plan's limits.
 *
 * Used whenever that account is signed in; CLAUDE_BACKEND=api keeps the API
 * key anyway, CLAUDE_BACKEND=claude-code insists on the plan.
 */

export async function viaClaudeCode(): Promise<boolean> {
  // Settings › General, else CLAUDE_BACKEND: 'auto' | 'claude-code' | 'api'.
  const want = getSetting('CLAUDE_BACKEND');
  if (want === 'api') return false;
  if (want === 'claude-code') return true;
  return (await claudeStatus()).signedIn;
}

type Block = Anthropic.ContentBlockParam | Anthropic.Beta.BetaContentBlockParam;

/** What zodOutputFormat (or a lenient wrapper of it) returns. */
export interface JsonFormat<T> {
  schema: Record<string, unknown>;
  parse: (content: string) => T;
}

export interface ClaudeCodeResult<T> {
  parsed: T;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number };
}

/** The token counts a result message carries (the call log reads them). */
interface ResultUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}
interface ModelTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

/** Errors Claude Code itself calls transient: another process refreshing the shared sign-in. */
const TRANSIENT = /refresh(ing)? (the )?OAuth token|usually transient/i;

/** The account hit a usage limit: another account can take the call. */
const LIMIT = /usage limit|rate.?limit|hit your (usage |session |weekly |opus )?limit|(session|weekly) limit|limit (reached|will reset)|out of (extra )?usage|\b429\b/i;
/** The account's sign-in no longer works: another account can take the call. */
const AUTH = /\/login|not logged in|log ?in again|authenticat|oauth token (has )?(expired|revoked)|invalid api key|unauthori[sz]ed|\b401\b|\b403\b/i;

export const NOT_SIGNED_IN =
  'Claude · plan is not signed in. Sign in on Account › Plans, or set Settings › General › "Planner, analysis, QC" to Claude API only (needs a Claude API key on Account › API keys).';

/**
 * One structured answer, on the Claude accounts in turn: claudeOrder (not at
 * a limit, least used first), less the ones lib/accounts/health.ts holds back
 * for this model family — resting (Opus's week used up rests Opus only), off,
 * or needing a new sign-in. When every account rests and the first is back in
 * a few seconds, the call waits for it; otherwise it fails saying when.
 *
 * When an account cannot take the call the next one does:
 *   - at its limit → it rests until the window's reset time (from the call's
 *     rate-limit event), else a growing wait (2s → 5 min);
 *   - its sign-in is gone and Claude Code could not renew it → "needs sign-in"
 *     until it is signed in again;
 *   - its proxy is down → skipped (never run without it).
 * An error about the prompt or the answer is not passed on.
 *
 * The worker and the app share each sign-in, and two processes refreshing it
 * at once fail one call ("retry in a minute") — that call is tried again on
 * the same account rather than reported as a failed check.
 */
export async function claudeCodeStructured<T>(args: Parameters<typeof once<T>>[0]): Promise<ClaudeCodeResult<T>> {
  const family = claudeFamily(args.model);
  // Least used first, or the user's order when set to Manual (lib/accounts/priority.ts).
  const ranked = applyPriority('claude', await claudeOrder(), claudeId);
  // No account at all: say what to do (running slot 1 anyway would make its folder, listing an account never added).
  if (!claudeSlots().length) throw new Error(NOT_SIGNED_IN);
  // None signed in: the first account's own error says what to do.
  const order = ranked.length ? await orderOrWait('Claude · plan', ranked, claudeId, family, args.signal) : [claudeSlots()[0]];
  let last: unknown = null;
  for (const [i, slot] of order.entries()) {
    const id = claudeId(slot);
    try {
      const out = await onSlot<T>(args, slot);
      noteSuccess(id, family);
      return out;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const proxyDown = err instanceof Error && err.name === 'ProxyDown';
      const limit = !proxyDown && LIMIT.test(message);
      const auth = !proxyDown && !limit && AUTH.test(message);
      if (args.signal?.aborted || !(proxyDown || limit || auth)) throw err;
      // No account was signed in at all: say what to do, not Claude Code's "Please run /login",
      // and don't call a sign-in that never existed "expired".
      if (auth && !ranked.length) throw new Error(NOT_SIGNED_IN);
      if (limit) {
        await noteClaudeLimit(slot);
        // The rate-limit event usually set the exact rest already; without one, a growing wait.
        if (!restNow(id, family)) noteFailure(id, { kind: 'rate', reason: `Claude plan limit: ${message.slice(0, 120)}`, model: null });
      } else if (auth) {
        forgetClaudeStatus(slot);
        markNeedsLogin(id, 'Claude sign-in expired: sign in again');
      }
      last = err;
      if (i < order.length - 1) {
        console.warn(`[claude-plan] account #${slot}: ${message.slice(0, 120)} — trying the next Claude account`);
        logSwitch(`claude:${slot}`, message.slice(0, 160));
      }
    }
  }
  throw last;
}

async function onSlot<T>(args: Parameters<typeof once<T>>[0], slot: number): Promise<ClaudeCodeResult<T>> {
  for (let attempt = 1; ; attempt++) {
    try {
      // An expired sign-in is refreshed by one process, not by every parallel call (lib/claudeCode/fresh.ts).
      await ensureFresh(slot);
      // Counted for the account's pace (lib/accounts/pacing.ts) as the call starts.
      noteStart(claudeId(slot));
      return await once<T>(args, slot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt >= 3 || !TRANSIENT.test(message) || args.signal?.aborted) throw err;
      await new Promise((r) => setTimeout(r, attempt * 8000));
    }
  }
}

async function once<T>(
  args: {
    model: string;
    system: string;
    content: string | Block[];
    format: JsonFormat<T>;
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    signal?: AbortSignal;
    /** What the call is for, in the call log (lib/claudeCode/callLog.ts): "qc-clip", "analyze"… */
    task?: string;
    /**
     * Keep Claude Code's prompt cache (written for an hour). Off by default: each
     * call here is a one-off with its own images, so the cache written for it is
     * never read again and only costs. On for a long prompt that repeats word for
     * word — the planner's style library.
     */
    cache?: boolean;
    /**
     * The same request split for the prompt cache (lib/claudeCode/forkCache.ts): `shared` is
     * what many calls repeat word for word (a run's product photos), `own` what this call
     * adds. Used when the fork cache is on; otherwise `content` goes as it is.
     */
    fork?: { shared: Block[]; own: Block[] };
  },
  slot = 1,
): Promise<ClaudeCodeResult<T>> {
  if (args.fork && forkCacheOn()) {
    const effort = args.effort ?? 'high';
    const key = { slot, model: args.model, effort, system: args.system, schema: args.format.schema, shared: args.fork.shared };
    try {
      const shared = args.fork.shared;
      const sid = await baseSession(key, () => firstSession({ ...args, effort, content: shared, task: `${args.task ?? 'other'}-base` }, slot));
      return await run<T>({ ...args, content: forkTurn(args.fork.own) }, slot, sid);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      forgetBase(key);
      // A limit or a lost sign-in moves to the next account as before; anything else (a
      // session that could not be resumed) is asked once more, whole.
      if (args.signal?.aborted || LIMIT.test(message) || AUTH.test(message) || TRANSIENT.test(message)) throw err;
      console.warn(`[claude-plan] fork cache: ${message.slice(0, 160)} — asking without it`);
    }
  }
  return run<T>(args, slot, null);
}

/**
 * The base session of a fork-cached request: its shared blocks and a placeholder answer
 * held to the same schema (a different output format would change the cached prefix).
 * Returns the session id, saved by Claude Code under the slot's config folder.
 */
async function firstSession<T>(args: Parameters<typeof once<T>>[0], slot: number): Promise<string> {
  let sid = '';
  await run<T>({ ...args, content: [...(args.content as Block[]), { type: 'text', text: BASE_TURN }] }, slot, null, (id) => (sid = id), true);
  if (!sid) throw new Error('the base session has no id');
  return sid;
}

async function run<T>(
  args: Parameters<typeof once<T>>[0],
  slot: number,
  /** A base session to fork (the fork cache), or null for a one-off call. */
  resume: string | null,
  onSession?: (id: string) => void,
  /** Keep the session on disk (a fork cache base). */
  keep = false,
): Promise<ClaudeCodeResult<T>> {
  async function* prompt(): AsyncIterable<SDKUserMessage> {
    yield {
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content: args.content as Anthropic.MessageParam['content'] },
    };
  }
  const cached = resume !== null || keep;
  let sessionId: string | null = null;

  const abort = new AbortController();
  const onAbort = () => abort.abort();
  args.signal?.addEventListener('abort', onAbort, { once: true });
  const effort = args.effort ?? 'high';
  const started = Date.now();
  // What the call log records, from the result message (success or not).
  let seen: { usage?: ResultUsage; modelUsage?: Record<string, ModelTokens>; usd?: number } = {};
  let failure: string | undefined = 'ended without a result';
  try {
    for await (const m of query({
      prompt: prompt(),
      options: {
        model: args.model,
        systemPrompt: args.system,
        tools: [],
        settingSources: [],
        // A fork-cache base is kept on disk to be forked; each fork is removed when done.
        persistSession: cached,
        ...(resume ? { resume, forkSession: true } : {}),
        maxTurns: 3,
        effort,
        outputFormat: { type: 'json_schema', schema: args.format.schema },
        abortController: abort,
        // Without the key Claude Code uses the plan; with it, it would bill the key.
        // The slot's proxy, if any (throws ProxyDown rather than run without it).
        // The fork cache writes for 5 minutes (1.25×, not the hour's 2×): forks follow within seconds.
        env: {
          ...(await claudeEnv(slot)),
          ...(cached ? { FORCE_PROMPT_CACHING_5M: '1' } : args.cache ? {} : { DISABLE_PROMPT_CACHING: '1' }),
        },
        pathToClaudeCodeExecutable: claudeExe(),
      },
    })) {
      // The last one seen: a fork is given its own id, never the base's.
      if ('session_id' in m && m.session_id) {
        sessionId = m.session_id;
        onSession?.(m.session_id);
      }
      // The plan's 5-hour and weekly windows, as this call left them (Accounts card, banner).
      if (m.type === 'rate_limit_event') void noteClaudeRateLimit(m.rate_limit_info, slot);
      if (m.type !== 'result') continue;
      seen = { usage: m.usage, modelUsage: m.modelUsage, usd: m.total_cost_usd };
      if (m.subtype !== 'success') {
        throw new Error(`Claude · plan (${m.subtype}): ${('errors' in m && m.errors?.join('; ')) || 'no result'}`);
      }
      const out = (m as { structured_output?: unknown }).structured_output;
      if (out === undefined) {
        const said = String((m as { result?: unknown }).result ?? '')
          .replace(/\s+/g, ' ')
          .slice(0, 300);
        throw new Error(`Claude Code returned no structured output${said ? `: "${said}"` : '.'}`);
      }
      const u = m.usage;
      failure = undefined;
      return {
        parsed: args.format.parse(JSON.stringify(out)),
        usage: {
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
          cacheCreationTokens: u.cache_creation_input_tokens ?? 0,
        },
      };
    }
    throw new Error('Claude Code ended without a result.');
  } catch (err) {
    failure = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    throw err;
  } finally {
    args.signal?.removeEventListener('abort', onAbort);
    if (resume && sessionId && sessionId !== resume) void dropSession(slot, sessionId);
    const u = seen.usage;
    // Claude Code's side calls on other models (a small Haiku call each time).
    const side = Object.entries(seen.modelUsage ?? {})
      .filter(([model]) => model !== args.model)
      .reduce((a, [, x]) => a + x.inputTokens + x.outputTokens + x.cacheReadInputTokens + x.cacheCreationInputTokens, 0);
    void logClaudeCall({
      at: started,
      task: args.task ?? 'other',
      via: 'plan',
      model: args.model,
      effort,
      slot,
      ms: Date.now() - started,
      ok: !failure,
      ...(failure ? { error: failure } : {}),
      input: u?.input_tokens ?? 0,
      output: u?.output_tokens ?? 0,
      cacheRead: u?.cache_read_input_tokens ?? 0,
      cacheWrite: u?.cache_creation_input_tokens ?? 0,
      side,
      usd: seen.usd ?? null,
      images: countImages(args.content),
    });
  }
}
