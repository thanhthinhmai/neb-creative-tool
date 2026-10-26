import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { noteFailure, noteStart, noteStrike, noteSuccess, orderOrWait } from '../accounts/health';
import { applyPriority } from '../accounts/priority';
import { fetchFor } from '../proxy/proxy';
import { CODEX_SIGNED_OUT, codexId, codexTokens } from './auth';
import { codexAtLimit, codexOrder, noteCodexLimit, readCodexUsage } from './usage';
import { logSwitch } from '../accounts/events';

/**
 * One image from the ChatGPT Codex endpoint, signed in as the user
 * (lib/codex/auth.ts): the prompt and the reference images in, the picture
 * back in the answer. `store: false` — nothing is kept on the account: no
 * chat, nothing in the image library. Every call stands alone (the model
 * remembers no earlier picture), so continuity comes from the reference
 * images sent with it. Calls can run side by side.
 */

const ENDPOINT = process.env.CODEX_BASE_URL ?? 'https://chatgpt.com/backend-api/codex/responses';
// The chat model only calls the image tool (gpt-image-2-codex draws): a light one is enough.
// 'gpt-5' is refused for ChatGPT accounts; the list is GET …/codex/models?client_version=1.0.0.
export const CODEX_IMAGE_MODEL = process.env.CODEX_IMAGE_MODEL ?? 'gpt-5.6-luna';
const TIMEOUT_MS = Number(process.env.CODEX_IMAGE_TIMEOUT_MS ?? 5 * 60_000);

const INSTRUCTIONS =
  'You make one image with the image_generation tool for every request, then stop. Never answer with text instead of an image, never ask questions.';

/** The size asked of the tool: it draws close to it (1080x1920 came back 931x1690); the caller fits the exact aspect. */
export function codexSize(aspect: string): string {
  if (process.env.CODEX_IMAGE_SIZE) return process.env.CODEX_IMAGE_SIZE;
  if (aspect === '1:1') return '1024x1024';
  if (aspect === '16:9') return '1920x1080';
  return '1080x1920';
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function dataUrl(file: string): Promise<string> {
  const mime = MIME[path.extname(file).toLowerCase()] ?? 'image/png';
  return `data:${mime};base64,${(await readFile(file)).toString('base64')}`;
}

export interface CodexImageResult {
  data: Buffer;
  ext: string;
  /** What the tool reports it drew at (e.g. "1024x1536"). */
  size: string | null;
  revisedPrompt: string | null;
}

type ImageArgs = { prompt: string; aspectRatio: string; referenceFiles: string[]; quality?: 'low' | 'medium' | 'high' };

/**
 * The account refused the job before drawing it (signed out, refused, at its
 * limit); another account can take it. resetAt: the provider's own reset time.
 */
class CodexAccountError extends Error {
  constructor(
    message: string,
    readonly limit: boolean,
    readonly status: number | null = null,
    readonly resetAt: number | null = null,
  ) {
    super(message);
    this.name = 'CodexAccountError';
  }
}

/** The refusal in words for the Accounts page: the error's own message, without our prefix, status or JSON. */
function readable(message: string): string {
  const rest = message.replace(/^ChatGPT \(direct\)[^:]*: (\d{3} )?/, '');
  try {
    const j = JSON.parse(rest) as { error?: { message?: string } | string; message?: string };
    const m = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message);
    if (m) return m.slice(0, 160);
  } catch {
    /* not JSON */
  }
  return rest.slice(0, 160);
}

/** usage_limit_reached carries resets_at (unix s) or resets_in_seconds, at the top or under "error". */
function resetOf(body: unknown): number | null {
  const scan = (o: unknown): number | null => {
    if (!o || typeof o !== 'object') return null;
    const r = o as Record<string, unknown>;
    if (typeof r.resets_at === 'number' && r.resets_at > 0) return r.resets_at * 1000;
    if (typeof r.resets_in_seconds === 'number' && r.resets_in_seconds > 0) return Date.now() + r.resets_in_seconds * 1000;
    return scan(r.error) ?? scan(r.response);
  };
  if (typeof body === 'string') {
    try {
      return scan(JSON.parse(body));
    } catch {
      return null;
    }
  }
  return scan(body);
}

const LIMIT_WORDS = /usage_limit|usage limit|rate.?limit|limit (has been )?reached|too many requests|quota/i;

/**
 * One image on one of the signed-in accounts: least used first
 * (lib/codex/usage.ts), leaving out the ones turned off, needing a new
 * sign-in or resting (lib/accounts/health.ts).
 *
 * Only a refusal before the image is drawn passes it to the next account:
 *   - at its limit (429, usage_limit_reached): rests until the reset time it
 *     gives, else a growing wait; three such refusals in a minute while its
 *     usage said there was room rest it 15 minutes;
 *   - refused sign-in (401/403): the token is refreshed and the same account
 *     tried once more; a revoked sign-in leaves rotation until signed in
 *     again (lib/codex/auth.ts), another refusal rests it 2 minutes.
 * A network fault, a 5xx or a broken answer after the request went out is
 * not passed on (the image may have been drawn and counted), nor an error
 * about the prompt, nor a dead proxy.
 */
export async function codexImage(args: ImageArgs, signal?: AbortSignal): Promise<CodexImageResult> {
  // Least used first, or the user's order when set to Manual (lib/accounts/priority.ts).
  const slots = applyPriority('codex', await codexOrder(), codexId);
  if (!slots.length) throw new Error('ChatGPT (direct) is not signed in. Open Accounts → ChatGPT · direct and sign in.');
  const order = await orderOrWait('ChatGPT · direct', slots, codexId, null, signal);
  let last: unknown = null;
  for (const [i, slot] of order.entries()) {
    const id = codexId(slot);
    try {
      let out: CodexImageResult;
      try {
        out = await imageOn(slot, args, signal);
      } catch (err) {
        // A refused access token: refresh it and try this account once more.
        if (!(err instanceof CodexAccountError) || err.limit || signal?.aborted) throw err;
        await codexTokens(slot, true);
        out = await imageOn(slot, args, signal);
      }
      noteSuccess(id);
      return out;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const account = err instanceof CodexAccountError || message.startsWith(CODEX_SIGNED_OUT);
      if (signal?.aborted || !account) throw err;
      if (err instanceof CodexAccountError && err.limit) {
        const cached = await readCodexUsage(slot);
        noteFailure(id, {
          kind: 'rate',
          reason: readable(message),
          status: err.status ?? undefined,
          resetAt: err.resetAt,
        });
        // Its numbers said there was room: after three of these in a minute they are not believed (15-minute rest).
        if (!codexAtLimit(cached)) noteStrike(id, message.slice(0, 120));
        await noteCodexLimit(slot);
      } else if (err instanceof CodexAccountError) {
        noteFailure(id, { kind: 'auth', reason: 'sign-in refused after a refresh', status: err.status ?? undefined });
      }
      // A revoked sign-in was already marked "needs sign-in" by the refresh.
      last = err;
      if (i < order.length - 1) {
        console.warn(`[codex] account ${slot}: ${message.slice(0, 120)} — trying the next ChatGPT account`);
        logSwitch(`codex:${slot}`, message.slice(0, 160));
      }
    }
  }
  throw last;
}

async function imageOn(slot: number, args: ImageArgs, signal?: AbortSignal): Promise<CodexImageResult> {
  const tokens = await codexTokens(slot);
  const content: unknown[] = [{ type: 'input_text', text: args.prompt }];
  for (const f of args.referenceFiles) content.push({ type: 'input_image', image_url: await dataUrl(f) });

  const body = {
    model: CODEX_IMAGE_MODEL,
    instructions: INSTRUCTIONS,
    input: [{ type: 'message', role: 'user', content }],
    tools: [
      {
        type: 'image_generation',
        size: codexSize(args.aspectRatio),
        quality: args.quality ?? 'high',
        output_format: 'png',
        // No input_fidelity: the endpoint's image model (gpt-image-2-codex) refuses it.
      },
    ],
    tool_choice: 'auto',
    parallel_tool_calls: false,
    store: false,
    stream: true,
  };

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  // Counted for the account's pace (lib/accounts/pacing.ts) as the request goes out.
  noteStart(codexId(slot));
  // Through the account's proxy when it has one (a dead proxy throws ProxyDown, not passed on).
  const res = await (
    await fetchFor(codexId(slot))
  )(ENDPOINT, {
    method: 'POST',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      authorization: `Bearer ${tokens.accessToken}`,
      ...(tokens.accountId ? { 'chatgpt-account-id': tokens.accountId } : {}),
      'openai-beta': 'responses=experimental',
      originator: 'codex_cli_rs',
      session_id: randomUUID(),
      accept: 'text/event-stream',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const text = (await res.text().catch(() => '')).slice(0, 400);
    const message = `ChatGPT (direct)${tokens.email ? ` · ${tokens.email}` : ''}: ${res.status} ${text}`;
    if (res.status === 429 || ((res.status === 403 || res.status === 400) && LIMIT_WORDS.test(text)))
      throw new CodexAccountError(message, true, res.status, resetOf(text));
    if (res.status === 401 || res.status === 403) throw new CodexAccountError(message, false, res.status);
    throw new Error(message);
  }

  // Server-sent events: the image arrives in the image_generation_call item.
  const decoder = new TextDecoder();
  let buffer = '';
  let image: CodexImageResult | null = null;
  let failure: string | null = null;
  let failureReset: number | null = null;
  let said = '';
  const reader = res.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (!data || data === '[DONE]') continue;
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      const type = String(event.type ?? '');
      const item = event.item as Record<string, unknown> | undefined;
      if (type === 'response.output_item.done' && item?.type === 'image_generation_call' && typeof item.result === 'string') {
        image = {
          data: Buffer.from(item.result, 'base64'),
          ext: String(item.output_format ?? 'png'),
          size: (item.size as string | undefined) ?? null,
          revisedPrompt: (item.revised_prompt as string | undefined) ?? null,
        };
      } else if (type === 'response.output_text.delta') {
        said += String(event.delta ?? '');
      } else if (type === 'response.failed' || type === 'error') {
        const err = ((event.response as Record<string, unknown> | undefined)?.error ?? event.error ?? event) as Record<string, unknown>;
        failure = String(err.message ?? JSON.stringify(err)).slice(0, 400);
        failureReset = resetOf(event);
      }
    }
  }
  if (image) return image;
  // A limit answered inside the stream: refused before drawing, so another account can take it.
  if (failure && LIMIT_WORDS.test(failure)) throw new CodexAccountError(`ChatGPT (direct): ${failure}`, true, 429, failureReset);
  if (failure) throw new Error(`ChatGPT (direct): ${failure}`);
  throw new Error(`ChatGPT (direct): no image in the answer${said ? ` — it said: "${said.slice(0, 300)}"` : ''}.`);
}
