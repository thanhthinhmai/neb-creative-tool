/**
 * Which kind of AI account an account id is (lib/accounts/health.ts ids), as
 * the Accounts page groups them: Google Flow, ChatGPT (browser), ChatGPT ·
 * direct, Claude · plan, and each API-key service. Two accounts of one kind
 * must not share a proxy — they would show the provider the same IP, which is
 * what the proxies are there to avoid. Different kinds may share one.
 *
 * No server imports: the page uses it too. API keys need their provider
 * passed in (their id is only a fingerprint).
 */

export function accountService(id: string, keyProvider?: string | null): string {
  if (id.startsWith('browser:')) return `browser:${id.slice('browser:'.length).replace(/-\d+$/, '')}`;
  if (id.startsWith('codex:')) return 'codex';
  if (id.startsWith('claude:')) return 'claude';
  if (id.startsWith('key:')) return `key:${keyProvider ?? 'unknown'}`;
  return id;
}

/** An account id in words, for "already used by …". */
export function accountLabel(id: string, keyLabel?: string | null): string {
  const rest = id.slice(id.indexOf(':') + 1);
  if (id.startsWith('browser:')) {
    const m = /^([a-z]+)(?:-(\d+))?$/.exec(rest);
    const base = m?.[1] === 'flow' ? 'Google Flow' : m?.[1] === 'chatgpt' ? 'ChatGPT' : m?.[1] === 'meta' ? 'Muse' : m?.[1] === 'grok' ? 'Grok' : rest;
    return m?.[2] ? `${base} #${m[2]}` : base;
  }
  if (id.startsWith('codex:')) return `ChatGPT · direct #${rest}`;
  if (id.startsWith('claude:')) return `Claude · plan #${rest}`;
  return keyLabel ?? 'an API key';
}
