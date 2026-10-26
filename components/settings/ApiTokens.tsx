'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input, Menu, Modal, Notice, Select, Switch, Textarea, confirmDialog, toast, type Tone } from '@/components/ui';

/** The token list's columns on a tablet and up (a phone stacks each row). */
const COLS = 'sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_40px]';
const RATES = [10, 30, 60, 120, 300];

interface Rules {
  canSpend: boolean;
  dailyPaidLimit: number | null;
  alertPaidAt: number | null;
  rateLimit: number;
  allowIps: string[];
}

interface Token extends Rules {
  id: string;
  name: string;
  prefix: string;
  role: 'owner' | 'member';
  username: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  today: { requests: number; paid: number; blocked: number };
}

interface RequestRow {
  at: string;
  method: string;
  path: string;
  paid: string | null;
  outcome: 'allowed' | 'replay' | 'no-spend' | 'daily-limit' | 'rate-limit' | 'ip';
  ip: string | null;
}

const OUTCOME: Record<RequestRow['outcome'], { label: string; tone: Tone }> = {
  allowed: { label: 'Let through', tone: 'success' },
  replay: { label: 'Replayed', tone: 'neutral' },
  'no-spend': { label: 'No spending', tone: 'danger' },
  'daily-limit': { label: 'Daily limit', tone: 'warn' },
  'rate-limit': { label: 'Too fast', tone: 'warn' },
  ip: { label: 'Address', tone: 'danger' },
};

/** The rules as typed in the form (numbers as text, addresses one per line). */
interface RulesForm {
  canSpend: boolean;
  dailyPaidLimit: string;
  alertPaidAt: string;
  rateLimit: string;
  allowIps: string;
}

const NEW_RULES: RulesForm = { canSpend: false, dailyPaidLimit: '20', alertPaidAt: '10', rateLimit: '60', allowIps: '' };

const toForm = (r: Rules): RulesForm => ({
  canSpend: r.canSpend,
  dailyPaidLimit: r.dailyPaidLimit?.toString() ?? '',
  alertPaidAt: r.alertPaidAt?.toString() ?? '',
  rateLimit: String(r.rateLimit),
  allowIps: r.allowIps.join('\n'),
});

const toBody = (f: RulesForm) => ({
  canSpend: f.canSpend,
  dailyPaidLimit: f.dailyPaidLimit.trim() || null,
  alertPaidAt: f.alertPaidAt.trim() || null,
  rateLimit: Number(f.rateLimit),
  allowIps: f.allowIps,
});

/** What to paste into an agent so it can learn the API and use it. */
function agentBrief(origin: string, token: string): string {
  return [
    'You can use the Creative-tool app through its HTTP API.',
    `Base URL: ${origin}`,
    `Send this header on every request: Authorization: Bearer ${token}`,
    `API reference (OpenAPI 3.0 JSON, same header): ${origin}/docs-json`,
    `Readable docs: ${origin}/docs`,
    `MCP server (Streamable HTTP, same header): ${origin}/api/mcp`,
    'Read the reference first. Operations marked paid spend money or credits: ask before calling them,',
    'and send an Idempotency-Key header (any unique string) so a retry never starts the work twice.',
    'Long work (frames, clips, renders) runs on the worker: start it, then poll the matching GET or use a webhook.',
    'File fields accept an http(s) URL instead of an uploaded file.',
  ].join('\n');
}

const mcpCommand = (origin: string, token: string) => `claude mcp add --transport http creative-tool ${origin}/api/mcp --header "Authorization: Bearer ${token}"`;
const mcpJson = (origin: string, token: string) =>
  JSON.stringify({ mcpServers: { 'creative-tool': { type: 'http', url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, { tone: 'success' });
  } catch {
    toast('Could not copy — select the text and copy it.', { tone: 'error' });
  }
}

async function call(method: string, url: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> & { error?: string } }> {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(
    () => null,
  );
  const j = res ? await res.json().catch(() => ({})) : {};
  return { ok: Boolean(res?.ok), j };
}

/** The rules of a token: spending, daily cap, alert, speed, addresses. Used when making and when editing one. */
function RulesFields({ value, onChange }: { value: RulesForm; onChange: (v: RulesForm) => void }) {
  const set = (p: Partial<RulesForm>) => onChange({ ...value, ...p });
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="sm:col-span-3">
        <Switch
          checked={value.canSpend}
          onChange={(canSpend) => set({ canSpend })}
          label={
            <span className="text-[14px]">
              <b className="font-medium text-ink">May spend money or credits</b>
              <span className="text-ink-3"> — drawing frames, making clips, voices, Claude calls. Off: those calls are refused (403).</span>
            </span>
          }
        />
      </div>
      <Field label="Paid calls a day" hint="Empty = no limit. Resets at midnight.">
        <Input controlSize="sm" inputMode="numeric" disabled={!value.canSpend} value={value.dailyPaidLimit} onChange={(e) => set({ dailyPaidLimit: e.target.value })} />
      </Field>
      <Field label="Alert after" hint="Telegram / webhook when today’s paid calls reach this. Empty = none.">
        <Input controlSize="sm" inputMode="numeric" disabled={!value.canSpend} value={value.alertPaidAt} onChange={(e) => set({ alertPaidAt: e.target.value })} />
      </Field>
      <Field label="Requests a minute" hint="More answer 429 with Retry-After.">
        <Select controlSize="sm" value={value.rateLimit} onChange={(e) => set({ rateLimit: e.target.value })}>
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Only from these addresses" hint="IPs or ranges (203.0.113.0/24), one per line. Empty = any address. Reliable only behind a reverse proxy that sets X-Forwarded-For (nginx / Caddy on a VPS); reached directly, a caller can fake its address." className="sm:col-span-3">
        <Textarea rows={2} className="font-mono text-[13px]" value={value.allowIps} onChange={(e) => set({ allowIps: e.target.value })} placeholder="203.0.113.7" />
      </Field>
    </div>
  );
}

/**
 * API tokens (owner only): let a script or an AI agent call the app's API
 * with "Authorization: Bearer ct_…". The token is shown once; the list keeps
 * only its first characters. Each token has its own rules — may it spend, how
 * many paid calls a day, how fast, from where — and a log of its requests.
 */
export function ApiTokensSection() {
  const [list, setList] = useState<{ tokens: Token[]; at: number } | null>(null);
  const tokens = list?.tokens ?? null;
  /** Keeps the list with the time it was read, to tell which tokens have ended. */
  const setTokens = (t: Token[]) => setList({ tokens: t, at: Date.now() });
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', role: 'member' as 'owner' | 'member', days: '90' });
  const [rules, setRules] = useState<RulesForm>(NEW_RULES);
  const [busy, setBusy] = useState(false);
  // The token just made: shown once in a dialog.
  const [made, setMade] = useState<{ name: string; token: string } | null>(null);
  // Editing one token's rules.
  const [editing, setEditing] = useState<{ token: Token; name: string; rules: RulesForm } | null>(null);
  // One token's request log.
  const [log, setLog] = useState<{ token: Token; rows: RequestRow[] | null } | null>(null);
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => '',
  );

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/tokens', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setTokens(j.tokens))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function create() {
    setBusy(true);
    const body = { name: form.name, role: form.role, days: form.days === 'never' ? null : Number(form.days), ...toBody(rules) };
    const { ok, j } = await call('POST', '/api/settings/tokens', body);
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not make the token.', { tone: 'error' });
    setTokens(j.tokens as Token[]);
    setMade({ name: form.name, token: j.token as string });
    setForm({ name: '', role: 'member', days: '90' });
    setRules(NEW_RULES);
    setAdding(false);
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy(true);
    const { ok, j } = await call('PATCH', '/api/settings/tokens', { id: editing.token.id, name: editing.name, ...toBody(editing.rules) });
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not save the token.', { tone: 'error' });
    setTokens(j.tokens as Token[]);
    toast('Saved — it applies from the next request.', { tone: 'success' });
    setEditing(null);
  }

  async function openLog(t: Token) {
    setLog({ token: t, rows: null });
    const { ok, j } = await call('GET', `/api/settings/tokens?id=${t.id}&limit=200`);
    setLog({ token: t, rows: ok ? (j.requests as RequestRow[]) : [] });
  }

  async function revoke(t: Token) {
    const ok = await confirmDialog({
      title: `Revoke “${t.name}”?`,
      message: 'Anything using this token stops working at once. This cannot be undone.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    const r = await call('DELETE', `/api/settings/tokens?id=${t.id}`);
    if (!r.ok) return toast(r.j.error ?? 'Could not revoke the token.', { tone: 'error' });
    setTokens(r.j.tokens as Token[]);
    toast(`“${t.name}” revoked.`, { tone: 'success' });
  }

  const when = (s: string | null, none = 'never') => (s ? new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : none);
  const ended = (t: Token) => Boolean(t.expiresAt && new Date(t.expiresAt).getTime() < (list?.at ?? 0));
  const limits = (t: Token) =>
    [
      t.canSpend ? (t.dailyPaidLimit ? `${t.today.paid}/${t.dailyPaidLimit} paid today` : `${t.today.paid} paid today`) : null,
      `${t.rateLimit}/min`,
      t.allowIps.length ? `${t.allowIps.length} address${t.allowIps.length === 1 ? '' : 'es'}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="API tokens"
          description={
            <>
              Let a script or an AI agent work with this app through its API. It sends the token as <code className="text-ink-2">Authorization: Bearer ct_…</code>{' '}
              and acts as you. <b className="font-medium text-ink-2">Member</b>: makes videos and ads. <b className="font-medium text-ink-2">Owner</b>: also accounts,
              keys, proxies and settings. Spending is off unless you allow it, with a daily limit.
            </>
          }
          actions={
            !adding && (
              <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                New token
              </Button>
            )
          }
        />

        {adding && (
          <div className="mb-4 space-y-4 rounded-control border border-line bg-subtle p-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_170px_150px]">
              <Field label="Name" hint="Who will use it, e.g. “Claude agent”.">
                <Input controlSize="sm" autoComplete="off" maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-autofocus />
              </Field>
              <Field label="Can do">
                <Select controlSize="sm" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'owner' | 'member' })}>
                  <option value="member">Member</option>
                  <option value="owner">Owner (everything)</option>
                </Select>
              </Field>
              <Field label="Ends">
                <Select controlSize="sm" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })}>
                  <option value="7">In 7 days</option>
                  <option value="30">In 30 days</option>
                  <option value="90">In 90 days</option>
                  <option value="365">In a year</option>
                  <option value="never">Never</option>
                </Select>
              </Field>
            </div>
            <RulesFields value={rules} onChange={setRules} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy || !form.name.trim()} onClick={() => void create()}>
                Make token
              </Button>
            </div>
          </div>
        )}

        {!tokens ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : !tokens.length ? (
          <p className="text-body text-ink-3">No tokens yet.</p>
        ) : (
          <div role="table" aria-label="API tokens" className="text-[14px]">
            <div role="row" className={`hidden h-10 items-center gap-x-4 border-b border-line text-caption font-medium text-ink-3 sm:grid ${COLS}`}>
              <span role="columnheader">Token</span>
              <span role="columnheader">Can do</span>
              <span role="columnheader">Today</span>
              <span role="columnheader">Last used · ends</span>
              <span role="columnheader" className="sr-only">
                Actions
              </span>
            </div>
            {tokens.map((t) => (
              <div role="row" key={t.id} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line py-3 last:border-0 ${COLS}`}>
                <span role="cell" className="min-w-0">
                  <span className="block truncate font-medium text-ink" title={t.name}>
                    {t.name}
                  </span>
                  <span className="block truncate text-[13px] text-ink-3" title={`Made by ${t.username}, ${when(t.createdAt)}`}>
                    <code>{t.prefix}…</code> · by {t.username}
                  </span>
                </span>
                <span role="cell" className="order-3 col-span-2 flex min-w-0 flex-wrap items-center gap-1.5 sm:order-none sm:col-span-1">
                  <Badge tone={t.role === 'owner' ? 'accent' : 'neutral'}>{t.role === 'owner' ? 'Owner' : 'Member'}</Badge>
                  <Badge tone={t.canSpend ? 'warn' : 'neutral'}>{t.canSpend ? 'Can spend' : 'No spending'}</Badge>
                  {ended(t) && <Badge tone="danger">Ended</Badge>}
                </span>
                <span role="cell" className="order-4 col-span-2 min-w-0 text-[13px] text-ink-2 sm:order-none sm:col-span-1">
                  <span className="block">
                    {t.today.requests} request{t.today.requests === 1 ? '' : 's'}
                    {t.today.blocked ? <span className="text-danger"> · {t.today.blocked} stopped</span> : null}
                  </span>
                  <span className="block truncate text-ink-3" title={limits(t)}>
                    {limits(t)}
                  </span>
                </span>
                <span role="cell" className="order-5 col-span-2 min-w-0 text-[13px] text-ink-2 sm:order-none sm:col-span-1">
                  <span className="block truncate">Used {when(t.lastUsedAt)}</span>
                  <span className={`block truncate ${ended(t) ? 'text-danger' : 'text-ink-3'}`}>Ends {when(t.expiresAt)}</span>
                </span>
                <span role="cell" className="order-2 justify-self-end sm:order-none">
                  <Menu
                    label={`Actions for ${t.name}`}
                    items={[
                      { label: 'Requests', onSelect: () => void openLog(t) },
                      { label: 'Edit rules', onSelect: () => setEditing({ token: t, name: t.name, rules: toForm(t) }) },
                      'divider',
                      { label: 'Revoke', danger: true, onSelect: () => void revoke(t) },
                    ]}
                  />
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="For agents" description="What an agent needs to learn the API and use it. The reference is in the OpenAPI format most agents read." />
        <dl className="grid gap-x-4 gap-y-2 text-[14px] sm:grid-cols-[160px_minmax(0,1fr)]">
          <dt className="text-ink-3">Base URL</dt>
          <dd className="min-w-0 break-all font-mono text-[13px] text-ink">{origin || '…'}</dd>
          <dt className="text-ink-3">Header</dt>
          <dd className="min-w-0 break-all font-mono text-[13px] text-ink">Authorization: Bearer &lt;token&gt;</dd>
          <dt className="text-ink-3">API reference</dt>
          <dd className="min-w-0 break-all font-mono text-[13px]">
            <a className="text-ink underline-offset-2 hover:underline" href="/docs-json" target="_blank" rel="noopener">
              {origin}/docs-json
            </a>
          </dd>
          <dt className="text-ink-3">Readable docs</dt>
          <dd className="min-w-0 break-all font-mono text-[13px]">
            <a className="text-ink underline-offset-2 hover:underline" href="/docs" target="_blank" rel="noopener">
              {origin}/docs
            </a>
          </dd>
          <dt className="text-ink-3">MCP server</dt>
          <dd className="min-w-0 break-all font-mono text-[13px] text-ink">{origin}/api/mcp</dd>
        </dl>
        <div className="mt-4 space-y-3">
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <p className="text-[13.5px] font-medium text-ink-2">Claude Code</p>
              <Button size="sm" variant="ghost" onClick={() => void copy(mcpCommand(origin, '<token>'), 'Copied — put your token in place of <token>.')}>
                Copy
              </Button>
            </div>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-control border border-line bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink-2">
              {mcpCommand(origin, '<token>')}
            </pre>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <p className="text-[13.5px] font-medium text-ink-2">Other MCP clients (JSON)</p>
              <Button size="sm" variant="ghost" onClick={() => void copy(mcpJson(origin, '<token>'), 'Copied — put your token in place of <token>.')}>
                Copy
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-control border border-line bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink-2">{mcpJson(origin, '<token>')}</pre>
          </div>
        </div>
        <p className="mt-3 text-[13px] text-ink-3">
          A token cannot make other tokens, manage users or change a password. An agent on another computer needs an address it can reach (this app on the
          network or a VPS), not <code>localhost</code> — and over the internet, only through HTTPS.
        </p>
      </Card>

      <Modal
        open={Boolean(made)}
        onClose={() => setMade(null)}
        title={made ? `Token “${made.name}”` : ''}
        description="Copy it now: it is shown only this once. Lost it? Revoke it and make a new one."
        width={640}
        footer={
          <>
            <Button variant="ghost" onClick={() => made && void copy(made.token, 'Token copied.')}>
              Copy token
            </Button>
            <Button variant="ghost" onClick={() => made && void copy(mcpCommand(origin, made.token), 'Copied — run it in a terminal.')}>
              Copy MCP command
            </Button>
            <Button variant="primary" onClick={() => made && void copy(agentBrief(origin, made.token), 'Copied — paste it into the agent.')}>
              Copy for an agent
            </Button>
          </>
        }
      >
        {made && (
          <div className="space-y-3">
            <Input readOnly value={made.token} className="font-mono" aria-label="API token" onFocus={(e) => e.currentTarget.select()} />
            <Notice tone="warn">Anyone with this token can use the app as you. Keep it out of chats, screenshots and code you share.</Notice>
            <div>
              <p className="mb-1.5 text-[13.5px] font-medium text-ink-2">“Copy for an agent” copies:</p>
              <pre className="max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded-control border border-line bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink-2">
                {agentBrief(origin, `${made.token.slice(0, 9)}…`)}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing ? `Rules of “${editing.token.name}”` : ''}
        description="Applies from the next request."
        width={640}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || !editing?.name.trim()} onClick={() => void saveEdit()}>
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="space-y-4">
            <Field label="Name">
              <Input controlSize="sm" maxLength={60} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </Field>
            <RulesFields value={editing.rules} onChange={(r) => setEditing({ ...editing, rules: r })} />
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(log)}
        onClose={() => setLog(null)}
        title={log ? `Requests of “${log.token.name}”` : ''}
        description="The last 200, kept 30 days. “Let through” means the app accepted the call; the route’s own answer is not kept here."
        width={760}
      >
        {log &&
          (!log.rows ? (
            <p className="text-body text-ink-3">Reading…</p>
          ) : !log.rows.length ? (
            <p className="text-body text-ink-3">No requests yet.</p>
          ) : (
            <ul className="max-h-[420px] divide-y divide-line overflow-y-auto rounded-control border border-line text-[13px]">
              {log.rows.map((r, i) => (
                <li key={`${r.at}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span className="shrink-0 tabular-nums text-ink-3">{new Date(r.at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                  <Badge tone={OUTCOME[r.outcome].tone} className="h-5 shrink-0">
                    {OUTCOME[r.outcome].label}
                  </Badge>
                  <code className="min-w-0 flex-1 basis-[240px] break-all text-ink-2">
                    {r.method} {r.path}
                  </code>
                  {r.paid && (
                    <Badge tone="warn" className="h-5 shrink-0">
                      Paid
                    </Badge>
                  )}
                  {r.ip && <span className="shrink-0 text-ink-3">{r.ip}</span>}
                </li>
              ))}
            </ul>
          ))}
      </Modal>
    </div>
  );
}
