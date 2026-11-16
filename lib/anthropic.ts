import Anthropic from '@anthropic-ai/sdk';
import { defaultAnthropicBase, keyBaseUrl, keyChain, keyedFetch } from './keys';
import { getSetting } from './settings/general';

export { CLAUDE_MODEL } from './claudeModel';

/** The video pipeline's model (planner, analysis, prompt fixes, QC): Settings › General › Claude model · video. */
export function claudeModel(): string {
  return getSetting('CLAUDE_MODEL');
}

/** The model new chats start on: Settings › General › Claude model · chats. */
export function chatModel(): string {
  return getSetting('CHAT_MODEL');
}

/**
 * The server-side refusal fallback for a request on `model`: a decline (a
 * safety classifier's false positive on a product photo) is retried on a
 * fallback model inside the same request. Haiku has no server-side fallback,
 * so nothing is added for it.
 */
export function refusalFallback(model: string): { betas: string[]; fallbacks?: 'default' } {
  return /haiku/i.test(model) ? { betas: [] } : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
}

let rotating: Anthropic | null = null;
let plain: Anthropic | null = null;

/**
 * The Claude API client. With keys added on the Accounts page, every request
 * goes to the first usable key and moves to the next when one is refused, out
 * of credits or rate limited (lib/keys.ts). Without any, the SDK resolves
 * ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile, as
 * before.
 *
 * A key added with a Base URL of its own (a Claude-compatible proxy) has its
 * requests sent there, with the key in both headers a proxy may read.
 */
export function anthropicClient(): Anthropic {
  if (!keyChain('ANTHROPIC_API_KEY').length) return (plain ??= new Anthropic());
  const base = defaultAnthropicBase();
  return (rotating ??= new Anthropic({
    baseURL: base,
    // Replaced on every request by the key the chain picks.
    apiKey: 'set-per-request',
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const { res } = await keyedFetch('ANTHROPIC_API_KEY', (key, f) => {
        const headers = new Headers(init?.headers);
        headers.set('x-api-key', key);
        const own = keyBaseUrl('ANTHROPIC_API_KEY', key);
        const href = String(url instanceof Request ? url.url : url);
        if (own && href.startsWith(base)) {
          headers.set('authorization', `Bearer ${key}`);
          return f(own + href.slice(base.length), { ...init, headers });
        }
        return f(url, { ...init, headers });
      });
      return res;
    },
  }));
}
