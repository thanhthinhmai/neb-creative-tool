'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Checkbox, Input, confirmDialog, toast } from '@/components/ui';

type Kind = 'needs-login' | 'all-resting' | 'proxy-down' | 'ip-change' | 'strike' | 'rest' | 'switch' | 'pace' | 'success' | 'manual' | 'frames-ready' | 'video-ready' | 'run-failed' | 'clips-ready' | 'qc-stopped' | 'qc-done' | 'api-token' | 'backup-failed' | 'channel-ready' | 'channel-outlier' | 'channel-digest' | 'schedule-pick' | 'schedule-problem' | 'schedule-done';

interface Settings {
  telegram: { token: string; chatId: string } | null;
  webhook: { url: string } | null;
  kinds: Record<Kind, boolean>;
  lastSent: { at: number; text: string } | null;
  lastError: { at: number; error: string } | null;
}

const KINDS: { kind: Kind; label: string }[] = [
  { kind: 'needs-login', label: 'An account needs you (sign in again, answer a check)' },
  { kind: 'all-resting', label: 'Every account of a kind is resting' },
  { kind: 'proxy-down', label: 'A proxy in use stops working' },
  { kind: 'ip-change', label: 'A proxy in use changes its IP' },
  { kind: 'strike', label: 'An account is refused 3 times in a minute' },
  { kind: 'rest', label: 'An account rests after a refusal' },
  { kind: 'switch', label: 'A job moves to another account' },
  { kind: 'pace', label: 'An account reaches its pace' },
  { kind: 'success', label: 'An account works again' },
  { kind: 'manual', label: 'Someone changes an account here' },
  { kind: 'frames-ready', label: 'A video’s frames wait for review' },
  { kind: 'video-ready', label: 'A video is exported' },
  { kind: 'run-failed', label: 'A video stops with an error' },
  { kind: 'clips-ready', label: 'A video’s clips are made (editor open)' },
  { kind: 'qc-stopped', label: 'The QC auto-fix stopped at a limit (tries, budget)' },
  { kind: 'qc-done', label: 'The QC auto-fix made every frame and clip pass' },
  { kind: 'api-token', label: 'API token spending (alert level or daily cap reached)' },
  { kind: 'backup-failed', label: 'The database backup failed' },
  { kind: 'channel-ready', label: 'A video tagged to one of our channels is ready to post (once per video and channel)' },
  { kind: 'channel-outlier', label: 'A competitor has a new outlier (once per video)' },
  { kind: 'channel-digest', label: 'Daily: today’s posts not yet posted, by channel (around 8:00)' },
  { kind: 'schedule-pick', label: 'Videos wait for your pick: outliers a clone schedule found, or videos ready to clone on Trends' },
  { kind: 'schedule-problem', label: 'A schedule failed or was held back (over its cap, videos still waiting, the app was off)' },
  { kind: 'schedule-done', label: 'A schedule ran (each run: scans, batches started)' },
];

/**
 * Notices outside the app — Telegram or a webhook (Discord, Slack…) — when an
 * account needs a person, so a worker running unattended does not sit still
 * unnoticed. The same event for the same account is sent at most once an hour.
 */
export function NotifySection() {
  const [s, setS] = useState<Settings | null>(null);
  const [token, setToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [webhook, setWebhook] = useState('');
  const [kinds, setKinds] = useState<Record<Kind, boolean> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<{ telegram?: boolean; webhook?: boolean }>({});

  useEffect(() => {
    let alive = true;
    void fetch('/api/notify', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Settings | null) => {
        if (!alive || !j) return;
        setS(j);
        setKinds(j.kinds);
        setChatId(j.telegram?.chatId ?? '');
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function post(body: Record<string, unknown>, what: string) {
    setBusy(what);

    const res = await fetch('/api/notify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (j && 'kinds' in j) {
      setS(j);
      setKinds(j.kinds);
    }
    return { ok: Boolean(res?.ok), j };
  }

  async function save() {
    const { ok, j } = await post({ action: 'save', telegramToken: token, telegramChatId: chatId, webhookUrl: webhook, kinds }, 'save');
    if (ok) {
      setToken('');
      setWebhook('');
      setReplacing({});
      toast('Saved.', { tone: 'success' });
    } else toast(j.error ?? 'Could not save.', { tone: 'error' });
  }

  async function test() {
    const { ok, j } = await post({ action: 'test' }, 'test');
    if (ok) toast('Test notice sent — check the chat.', { tone: 'success' });
    else toast(j.result?.error ?? j.error ?? 'Could not send.', { tone: 'error' });
  }

  async function clear(which: 'telegram' | 'webhook') {
    const ok = await confirmDialog({
      title: `Stop sending to ${which === 'telegram' ? 'Telegram' : 'the webhook'}?`,
      message: 'The saved details are removed. You can add them again later.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    await post({ action: 'save', [which === 'telegram' ? 'clearTelegram' : 'clearWebhook']: true }, 'save');
    if (which === 'telegram') setChatId('');
  }

  const configured = Boolean(s?.telegram || s?.webhook);
  const groups: { title: string; kinds: Kind[] }[] = [
    { title: 'Accounts', kinds: ['needs-login', 'all-resting', 'strike', 'rest', 'switch', 'pace', 'success', 'manual'] },
    { title: 'Proxies', kinds: ['proxy-down', 'ip-change'] },
    { title: 'Videos', kinds: ['frames-ready', 'video-ready', 'run-failed', 'clips-ready', 'qc-stopped', 'qc-done'] },
    { title: 'API tokens', kinds: ['api-token'] },
    { title: 'Backup', kinds: ['backup-failed'] },
    { title: 'Channels', kinds: ['channel-ready', 'channel-outlier', 'channel-digest'] },
    { title: 'Schedules', kinds: ['schedule-pick', 'schedule-problem', 'schedule-done'] },
  ];
  const labelOf = (k: Kind) => KINDS.find((x) => x.kind === k)?.label ?? k;

  /** A saved destination: "Connected · masked" with Replace and Remove. */
  const connected = (what: string, masked: string, onReplace: () => void, onRemove: () => void) => (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-subtle px-3 py-2">
      <Badge tone="success">Connected</Badge>
      <span className="min-w-0 flex-1 basis-[180px] truncate font-mono text-[13px] text-ink-2" title={masked}>
        {masked}
      </span>
      <Button size="sm" variant="ghost" onClick={onReplace}>
        Replace
      </Button>
      <Button size="sm" variant="ghost" className="text-danger" onClick={onRemove} aria-label={`Remove ${what}`}>
        Remove
      </Button>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Where to send notices"
          description="Hear about it outside the app when an account needs you. The same thing for the same account is sent at most once an hour."
        />
        {!s ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="min-w-0 space-y-2.5">
              <h3 className="text-subsection text-ink">Telegram</h3>
              {s.telegram && !replacing.telegram ? (
                connected(
                  'Telegram',
                  `Bot ${s.telegram.token}${s.telegram.chatId ? ` · chat ${s.telegram.chatId}` : ''}`,
                  () => setReplacing((r) => ({ ...r, telegram: true })),
                  () => void clear('telegram'),
                )
              ) : (
                <>
                  <Input
                    type="password"
                    autoComplete="off"
                    controlSize="sm"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    aria-label="Telegram bot token"
                    placeholder={s.telegram ? 'New bot token — empty keeps the saved one' : 'Bot token from @BotFather (123456:ABC…)'}
                    className="font-mono"
                  />
                  <Input
                    controlSize="sm"
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    aria-label="Telegram chat id"
                    placeholder="Chat id (from @userinfobot, or -100… for a group)"
                  />
                </>
              )}
            </div>
            <div className="min-w-0 space-y-2.5">
              <h3 className="text-subsection text-ink">Webhook</h3>
              {s.webhook && !replacing.webhook ? (
                connected(
                  'the webhook',
                  s.webhook.url,
                  () => setReplacing((r) => ({ ...r, webhook: true })),
                  () => void clear('webhook'),
                )
              ) : (
                <Input
                  type="password"
                  autoComplete="off"
                  controlSize="sm"
                  value={webhook}
                  onChange={(e) => setWebhook(e.target.value)}
                  aria-label="Webhook URL"
                  placeholder={s.webhook ? 'New URL — empty keeps the saved one' : 'Discord / Slack incoming webhook URL'}
                  className="font-mono"
                />
              )}
              <p className="text-[13px] text-ink-3">Discord, Slack or any service that takes an incoming webhook.</p>
            </div>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Send when" />
        {!s ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {groups.map((g) => (
              <fieldset key={g.title} className="min-w-0 space-y-2">
                <legend className="mb-2 text-caption font-semibold uppercase tracking-[0.08em] text-ink-3">{g.title}</legend>
                {g.kinds.map((kind) => (
                  <Checkbox
                    key={kind}
                    className="flex items-start [&>input]:mt-1"
                    label={<span className="text-[13.5px]">{labelOf(kind)}</span>}
                    checked={Boolean(kinds?.[kind])}
                    onChange={(e) => setKinds((k) => (k ? { ...k, [kind]: e.target.checked } : k))}
                  />
                ))}
              </fieldset>
            ))}
          </div>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button variant="primary" size="sm" disabled={!s || busy === 'save'} onClick={() => void save()}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </Button>
          <Button size="sm" disabled={!configured || Boolean(busy)} onClick={() => void test()} title={configured ? '' : 'Save Telegram or a webhook first'}>
            {busy === 'test' ? 'Sending…' : 'Send test'}
          </Button>
        </div>
        {s && (s.lastSent || s.lastError) && (
          <div className="mt-3 space-y-1 text-[13px] text-ink-3">
            {s.lastSent && (
              <p className="truncate" title={s.lastSent.text}>
                Last sent {new Date(s.lastSent.at).toLocaleString()}: {s.lastSent.text}
              </p>
            )}
            {s.lastError && (!s.lastSent || s.lastError.at > s.lastSent.at) && (
              <p className="line-clamp-2 break-words text-danger" title={s.lastError.error}>
                Last failure {new Date(s.lastError.at).toLocaleString()}: {s.lastError.error}
              </p>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
