import Anthropic from '@anthropic-ai/sdk';
import { keyChain, keyedFetch } from './keys';

let rotating: Anthropic | null = null;
let plain: Anthropic | null = null;

/**
 * The Claude API client. With keys added on the Accounts page, every request
 * goes to the first usable key and moves to the next when one is refused, out
 * of credits or rate limited (lib/keys.ts). Without any, the SDK resolves
 * ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile, as
 * before.
 */
export function anthropicClient(): Anthropic {
  if (!keyChain('ANTHROPIC_API_KEY').length) return (plain ??= new Anthropic());
  return (rotating ??= new Anthropic({
    // Replaced on every request by the key the chain picks.
    apiKey: 'set-per-request',
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const { res } = await keyedFetch('ANTHROPIC_API_KEY', (key, f) => {
        const headers = new Headers(init?.headers);
        headers.set('x-api-key', key);
        return f(url, { ...init, headers });
      });
      return res;
    },
  }));
}
