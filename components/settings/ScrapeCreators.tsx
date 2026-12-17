'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, CardHeader, Input, confirmDialog, toast } from '@/components/ui';

interface Check {
  at: number;
  ok: boolean;
  credits?: number;
  error?: string;
}
interface View {
  key: { key: string; savedAt: number; check: Check | null; credits: number | null; creditsAt: number | null } | null;
  channels?: { id: string; platform: string; handle: string; name: string | null; kind: string }[];
}

const when = (t: number) => new Date(t).toLocaleString();

/**
 * Settings › ScrapeCreators: the API key that reads public Instagram and
 * Facebook profiles we do not manage (lib/channels/scrapecreators.ts). Saved
 * sealed on this computer and checked at once (free).
 */
export function ScrapeCreatorsSection() {
  const [v, setV] = useState<View | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/scrapecreators', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: View | null) => {
        if (alive && j) setV(j);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function post(body: Record<string, unknown>, what: string) {
    setBusy(what);
    const res = await fetch('/api/settings/scrapecreators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (res?.ok && j && 'key' in j) setV(j as View);
    return { ok: Boolean(res?.ok), j: j as View & { error?: string } };
  }

  async function save() {
    const { ok, j } = await post({ action: 'save', apiKey }, 'save');
    if (!ok) return toast(j.error ?? 'Could not save.', { tone: 'error' });
    setApiKey('');
    setEditing(false);
    const c = j.key?.check;
    if (c?.ok) toast(`Saved. The key works${c.credits != null ? `: ${c.credits.toLocaleString()} credits left` : ''}.`, { tone: 'success' });
    else toast(`Saved, but ScrapeCreators refused it: ${c?.error ?? 'unknown reason'}`, { tone: 'error' });
  }

  async function check() {
    const { ok, j } = await post({ action: 'check' }, 'check');
    if (!ok) return toast(j.error ?? 'Could not check.', { tone: 'error' });
    const c = j.key?.check;
    toast(c?.ok ? `Works${c.credits != null ? `: ${c.credits.toLocaleString()} credits left` : ''}.` : (c?.error ?? 'ScrapeCreators refused it.'), { tone: c?.ok ? 'success' : 'error' });
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove the ScrapeCreators key?',
      message: 'The key is deleted from this computer. Instagram and Facebook channels it reads stop updating by themselves; numbers already read stay.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    await post({ action: 'clear' }, 'clear');
    setApiKey('');
    setEditing(false);
  }

  const key = v?.key ?? null;
  const showForm = !key || editing;
  const chans = v?.channels ?? [];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="ScrapeCreators"
          description="Reads the public videos of Instagram and Facebook profiles we do not manage, with views, likes and comments, so those channels update by themselves like TikTok and YouTube. Channels connected through the Meta app keep reading through Meta."
        />
        {!v ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : (
          <div className="space-y-4">
            {key && !editing && (
              <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-subtle px-3 py-2">
                {key.check?.ok ? <Badge tone="success">Works</Badge> : key.check ? <Badge tone="danger">Refused</Badge> : <Badge>Not checked</Badge>}
                <span className="min-w-0 flex-1 basis-[220px] truncate font-mono text-[13px] text-ink-2">
                  Key {key.key}
                  {key.credits != null ? ` · ${key.credits.toLocaleString()} credits left` : ''}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void check()} disabled={busy !== null}>
                  {busy === 'check' ? 'Checking…' : 'Check'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                  Replace
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove()} aria-label="Remove the ScrapeCreators key">
                  Remove
                </Button>
              </div>
            )}
            {key?.check && !key.check.ok && !editing && <p className="text-[13px] text-danger">{key.check.error}</p>}
            {key?.check && !editing && (
              <p className="text-[13px] text-ink-3">
                Last checked {when(key.check.at)}
                {key.creditsAt && key.creditsAt !== key.check.at ? ` · credits as of ${when(key.creditsAt)}` : ''}.
              </p>
            )}

            {showForm && (
              <div className="space-y-3">
                <label className="block min-w-0 space-y-1.5">
                  <span className="text-caption font-semibold text-ink-2">API key</span>
                  <Input type="password" controlSize="sm" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="From scrapecreators.com › Dashboard" className="font-mono" />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void save()} disabled={busy !== null || !apiKey.trim()}>
                    {busy === 'save' ? 'Checking…' : 'Save and check'}
                  </Button>
                  {editing && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            )}
            <p className="text-[13px] text-ink-3">The key is kept encrypted on this computer and never shown again, only its last 4 characters. Checking it costs no credit.</p>
          </div>
        )}
      </Card>

      {key?.check?.ok && (
        <Card>
          <CardHeader title="Channels it reads" description="Our and competitors' Instagram and Facebook channels not connected through the Meta app. Each is scanned once a day and with Scan now." />
          {chans.length === 0 ? (
            <p className="text-body text-ink-3">
              None yet: add an Instagram or Facebook channel in <Link href="/channels" className="underline">Channels</Link>.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {chans.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 text-body">
                  <Badge>{c.platform === 'instagram' ? 'Instagram' : 'Facebook'}</Badge>
                  <Link href={`/channels/${c.id}`} className="min-w-0 truncate text-ink hover:underline">
                    {c.name ? `${c.name} (${c.handle})` : c.handle}
                  </Link>
                  <span className="text-caption text-ink-3">{c.kind === 'own' ? 'ours' : 'competitor'}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Card>
        <CardHeader title="What it costs" />
        <ul className="list-disc space-y-1.5 pl-5 text-body text-ink-2">
          <li>
            Sign up on <b>scrapecreators.com</b> (free credits, no card), then copy the API key from its dashboard into the field above.
          </li>
          <li>One request is one credit. A scan uses about 2–4 per channel (Instagram: profile + up to 3 pages of posts; Facebook: up to 3 pages of reels + 1 of posts); a video added by link, 1.</li>
          <li>Instagram views are the public count (Facebook views of a cross-post are not in it). Facebook reel views can be rounded (1.2K). Private profiles cannot be read.</li>
        </ul>
      </Card>
    </div>
  );
}
