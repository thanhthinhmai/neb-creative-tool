import { createSdkMcpServer, query, tool, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { markNeedsLogin, noteFailure, noteStart, noteSuccess, orderOrWait, restNow } from '../accounts/health';
import { applyPriority } from '../accounts/priority';
import { claudeEnv, claudeExe, claudeId, claudeSlots, forgetClaudeStatus } from '../claudeCode/auth';
import { ensureFresh } from '../claudeCode/fresh';
import { logClaudeCall } from '../claudeCode/callLog';
import { NOT_SIGNED_IN } from '../claudeCode/structured';
import { claudeFamily, claudeOrder, noteClaudeLimit, noteClaudeRateLimit } from '../claudeCode/usage';
import { logSwitch } from '../accounts/events';
import { FLO_TOOLS, type ToolContext } from './tools';
import type { FloEvent } from './agent';
import { asOutput, toMcpContent, type AgentKit } from './kit';

/**
 * The AI Copywriter on the Claude plan (Pro/Max), through the Claude Agent SDK
 * — the same sign-in the planner and QC use (Account → Claude · plan).
 *
 * Its tools are the API path's tools (lib/flo/tools.ts), registered as an
 * in-process MCP server, so they run here, against this app's database, and
 * nothing else is available to the model (no shell, no files, no web).
 *
 * The SDK takes a prompt, not an arbitrary message list with tool blocks, so
 * the earlier turns go in as a plain transcript ahead of the new message.
 * Accounts rotate like everywhere else (claudeOrder + health), but only before
 * the first word streamed: after that a retry would repeat text the user
 * already saw.
 */

const SERVER = 'flo';
const MAX_TURNS = 14;

/** Input shapes for the SDK (zod), mirroring each tool's JSON schema. */
const SHAPES: Record<string, Record<string, z.ZodType>> = {
  read_brand_voice: {},
  scan_documents: { kind: z.enum(['brand_brief', 'document', 'research', 'image', 'video']).optional().describe('Optional filter.') },
  read_document: { id: z.string().describe('Document id from scan_documents.') },
  scan_project_files: {},
  save_document: {
    title: z.string().describe('Short, specific. Not "Document".'),
    body: z.string().describe('The complete piece, in markdown.'),
    kind: z.enum(['brand_brief', 'document', 'research']).describe('brand_brief only for the canonical Brand Brief.'),
  },
  generate_image: {
    prompt: z.string().describe('Subject and composition. No style words unless the user asked for a look.'),
    aspect_ratio: z.enum(['9:16', '1:1', '16:9']),
    title: z.string(),
  },
  generate_video: {
    prompt: z.string().describe('What is in the shot.'),
    motion: z.string().describe('One subject action plus one camera move. Keep it small.'),
    length_s: z.union([z.literal(3), z.literal(5), z.literal(8)]),
    aspect_ratio: z.enum(['9:16', '1:1', '16:9']),
    title: z.string(),
  },
};

const serverName = (kit?: AgentKit) => kit?.server ?? SERVER;
const toolName = (name: string, kit?: AgentKit) => `mcp__${serverName(kit)}__${name}`;

function server(ctx: ToolContext, kit?: AgentKit) {
  if (kit) {
    return createSdkMcpServer({
      name: kit.server,
      version: '1.0.0',
      alwaysLoad: true,
      tools: Object.entries(kit.tools).map(([name, t]) =>
        tool(name, t.description, t.shape, async (args) => {
          try {
            return { content: toMcpContent(asOutput(await t.run(args as Record<string, unknown>, ctx))) };
          } catch (err) {
            return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
          }
        }),
      ),
    });
  }
  return createSdkMcpServer({
    name: SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: Object.entries(FLO_TOOLS).map(([name, spec]) =>
      tool(name, spec.definition.description ?? name, SHAPES[name] ?? {}, async (args) => {
        try {
          const text = await spec.run(args as Record<string, unknown>, ctx);
          return { content: [{ type: 'text' as const, text }] };
        } catch (err) {
          return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
        }
      }),
    ),
  });
}

/** Errors that are about the account, not the request: the next account may take it. */
const LIMIT = /usage limit|rate.?limit|hit your (usage |session |weekly |opus )?limit|(session|weekly) limit|limit (reached|will reset)|out of (extra )?usage|\b429\b/i;
const AUTH = /\/login|not logged in|log ?in again|authenticat|oauth token (has )?(expired|revoked)|unauthori[sz]ed|\b401\b|\b403\b/i;

export async function* runFloOnPlan(args: {
  ctx: Omit<ToolContext, 'onActivity'>;
  system: string;
  prompt: string;
  model: string;
  signal?: AbortSignal;
  kit?: AgentKit;
  /** What the turn is for, in the call log (lib/claudeCode/callLog.ts); else "agent-<kit server>", or "flo". */
  task?: string;
}): AsyncGenerator<FloEvent> {
  const family = claudeFamily(args.model);
  const ranked = applyPriority('claude', await claudeOrder(), claudeId);
  if (!claudeSlots().length) throw new Error(NOT_SIGNED_IN);
  const order = ranked.length ? await orderOrWait('Claude · plan', ranked, claudeId, family, args.signal) : [claudeSlots()[0]];

  let last: unknown = null;
  for (const [i, slot] of order.entries()) {
    const id = claudeId(slot);
    let streamed = false;
    try {
      // An expired sign-in is refreshed by one process, not by every parallel call (lib/claudeCode/fresh.ts).
      await ensureFresh(slot);
      noteStart(id);
      for await (const event of onSlot(args, slot)) {
        if (event.type === 'text' || event.type === 'activity') streamed = true;
        yield event;
      }
      noteSuccess(id, family);
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const proxyDown = err instanceof Error && err.name === 'ProxyDown';
      const limit = !proxyDown && LIMIT.test(message);
      const auth = !proxyDown && !limit && AUTH.test(message);
      // No account was signed in at all: say what to do, and don't call that sign-in "expired".
      if (auth && !ranked.length && !streamed) throw new Error(NOT_SIGNED_IN);
      if (limit) {
        await noteClaudeLimit(slot);
        if (!restNow(id, family)) noteFailure(id, { kind: 'rate', reason: `Claude plan limit: ${message.slice(0, 120)}`, model: null });
      } else if (auth) {
        forgetClaudeStatus(slot);
        markNeedsLogin(id, 'Claude sign-in expired: sign in again');
      }
      // Once words reached the user, another account would repeat them: report instead.
      if (args.signal?.aborted || streamed || !(proxyDown || limit || auth)) throw err;
      last = err;
      if (i < order.length - 1) logSwitch(id, message.slice(0, 160));
    }
  }
  throw last ?? new Error('No Claude · plan account could take the turn.');
}

async function* onSlot(args: Parameters<typeof runFloOnPlan>[0], slot: number): AsyncGenerator<FloEvent> {
  const ctx: ToolContext = { ...args.ctx, signal: args.signal, onActivity: () => {} };
  async function* prompt(): AsyncIterable<SDKUserMessage> {
    yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: args.prompt } };
  }
  const abort = new AbortController();
  const onAbort = () => abort.abort();
  // Stopped while the account was being picked: an already-aborted signal never fires its event.
  if (args.signal?.aborted) throw new Error('Stopped by the user.');
  args.signal?.addEventListener('abort', onAbort, { once: true });
  const activity: { label: string }[] = [];
  let text = '';
  // What the call log records, from the result message: the whole turn, every step and tool round.
  const started = Date.now();
  let seen: { usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }; modelUsage?: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>; usd?: number } = {};
  let failure: string | undefined = 'ended without a result';
  try {
    for await (const m of query({
      prompt: prompt(),
      options: {
        model: args.model,
        systemPrompt: args.system,
        // Only this app's tools: no shell, files or web.
        tools: [],
        mcpServers: { [serverName(args.kit)]: server(ctx, args.kit) },
        allowedTools: Object.keys(args.kit?.tools ?? FLO_TOOLS).map((n) => toolName(n, args.kit)),
        permissionMode: 'dontAsk',
        settingSources: [],
        persistSession: false,
        includePartialMessages: true,
        maxTurns: args.kit?.maxIterations ?? MAX_TURNS,
        abortController: abort,
        // Without the API key Claude Code uses the plan; the slot's proxy, if any.
        env: await claudeEnv(slot),
        pathToClaudeCodeExecutable: claudeExe(),
      },
    })) {
      // Stopped: end now, even if Claude Code still sends what it had.
      if (abort.signal.aborted) throw new Error('Stopped by the user.');
      if (m.type === 'rate_limit_event') void noteClaudeRateLimit(m.rate_limit_info, slot);
      // Words as they come (the main thread only, not a sub-agent's).
      if (m.type === 'stream_event' && m.parent_tool_use_id === null) {
        const e = m.event;
        if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
          text += e.delta.text;
          yield { type: 'text', delta: e.delta.text };
        }
        // A new text block after a tool call: keep the narration readable.
        if (e.type === 'content_block_start' && e.content_block.type === 'text' && text && !text.endsWith('\n')) {
          text += '\n\n';
          yield { type: 'text', delta: '\n\n' };
        }
      }
      // A tool call: its chip, before it runs.
      if (m.type === 'assistant' && m.parent_tool_use_id === null) {
        for (const block of m.message.content) {
          if (block.type !== 'tool_use') continue;
          const name = block.name.replace(`mcp__${serverName(args.kit)}__`, '');
          const input = (block.input ?? {}) as Record<string, unknown>;
          const kitTool = args.kit?.tools[name];
          const spec = args.kit ? null : FLO_TOOLS[name];
          if (!kitTool && !spec) continue;
          const label = kitTool ? kitTool.label(input) : spec!.label(input, ctx);
          activity.push({ label });
          yield { type: 'activity', label };
        }
      }
      if (m.type !== 'result') continue;
      seen = { usage: m.usage, modelUsage: m.modelUsage, usd: m.total_cost_usd };
      if (m.subtype === 'success' || m.subtype === 'error_max_turns') failure = undefined;
      if (m.subtype === 'success') {
        // Signed out, Claude Code answers "Not logged in · Please run /login" as a successful result with nothing streamed.
        const said = String((m as { result?: unknown }).result ?? '');
        if (!text && !activity.length && AUTH.test(said)) throw new Error(`Claude · plan: ${said.slice(0, 200)}`);
        yield { type: 'done', text, activity };
        return;
      }
      if (m.subtype === 'error_max_turns') {
        const note = '\n\n_Stopped after the step limit. Say "continue" to pick up where it left off._';
        yield { type: 'text', delta: note };
        yield { type: 'done', text: text + note, activity };
        return;
      }
      throw new Error(`Claude · plan (${m.subtype}): ${('errors' in m && m.errors?.join('; ')) || 'no result'}`);
    }
    throw new Error('Claude Code ended without a result.');
  } catch (err) {
    failure = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    throw err;
  } finally {
    args.signal?.removeEventListener('abort', onAbort);
    const u = seen.usage;
    // Claude Code's side calls on other models (a small Haiku call each time).
    const side = Object.entries(seen.modelUsage ?? {})
      .filter(([model]) => model !== args.model)
      .reduce((a, [, x]) => a + x.inputTokens + x.outputTokens + x.cacheReadInputTokens + x.cacheCreationInputTokens, 0);
    void logClaudeCall({
      at: started,
      task: args.task ?? (args.kit ? `agent-${args.kit.server}` : 'flo'),
      via: 'plan',
      model: args.model,
      effort: null,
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
      images: 0,
    });
  }
}
