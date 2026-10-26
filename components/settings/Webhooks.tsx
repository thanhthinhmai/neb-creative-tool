'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Checkbox, Field, Input, Menu, Modal, Notice, Switch, confirmDialog, toast } from '@/components/ui';

interface Delivery {
  id: string;
  eventId: string;
  eventType: string;
  attempt: number;
  ok: boolean;
  statusCode: number | null;
  ms: number;
  error: string | null;
  at: string;
}

interface Endpoint {
  id: string;
  url: string;
  description: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastDelivery: Delivery | null;
  deliveries: Delivery[];
}

interface View {
  endpoints: Endpoint[];
  events: { type: string; label: string }[];
  publicUrl: string;
}

interface Draft {
  url: string;
  description: string;
  events: string[];
}

const VERIFY_SNIPPET = `// Node 18+: verify a Creative Tool webhook (Express shown; any framework works).
import crypto from 'node:crypto';
import express from 'express';

const SECRET = process.env.CT_WEBHOOK_SECRET; // whsec_… shown when the webhook was made
const app = express();

// Keep the raw body: the signature is over the exact bytes sent.
app.post('/ct-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const header = req.get('X-CT-Signature') ?? '';           // "t=1730000000,v1=ab12…"
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const expected = crypto.createHmac('sha256', SECRET).update(\`\${parts.t}.\${req.body}\`).digest('hex');
  const ok =
    parts.v1?.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected)) &&
    Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;    // refuse replays older than 5 min
  if (!ok) return res.status(400).send('bad signature');

  const event = JSON.parse(req.body);                      // { id, type, createdAt, data }
  // X-CT-Delivery (= event.id) is the same on every retry: skip ids you have already handled.
  console.log(event.type, event.data.links);
  res.sendStatus(200);                                     // answer 2xx within 10 s, work afterwards
});

app.listen(9911);`;

const EXAMPLE = `{
  "id": "5f0c2d1e-8a7b-4c3d-9e2f-1a0b9c8d7e6f",
  "type": "run.ready",
  "createdAt": "2026-10-26T09:30:00.000Z",
  "data": {
    "runId": "…",
    "name": "Texas mug · launch",
    "status": "ready",
    "links": {
      "app": "http://localhost:3000/editor/…",
      "api": "http://localhost:3000/api/runs/…",
      "file": "http://localhost:3000/generated/….mp4"
    }
  }
}`;

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, { tone: 'success' });
  } catch {
    toast('Could not copy — select the text and copy it.', { tone: 'error' });
  }
}

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> & Partial<View> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const j = res ? await res.json().catch(() => ({})) : {};
  return { ok: Boolean(res?.ok), j };
}

const when = (s: string) => new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });

function DeliveryBadge({ d }: { d: Delivery }) {
  if (d.ok) return <Badge tone="success">{d.statusCode ?? 'OK'}</Badge>;
  return <Badge tone="danger">{d.statusCode ?? 'Error'}</Badge>;
}

/** Event checkboxes for the new / edit form. */
function EventPicker({ events, value, onChange }: { events: View['events']; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
      <legend className="mb-1.5 text-[13.5px] font-medium text-ink-2">Events</legend>
      {events.map((e) => (
        <Checkbox
          key={e.type}
          checked={value.includes(e.type)}
          onChange={(ev) => onChange(ev.target.checked ? [...value, e.type] : value.filter((x) => x !== e.type))}
          label={
            <span className="min-w-0">
              <code className="text-[12.5px] text-ink">{e.type}</code> <span className="text-[13px] text-ink-3">· {e.label}</span>
            </span>
          }
        />
      ))}
    </fieldset>
  );
}

/**
 * API webhooks (owner only): addresses told when work finishes — frames wait
 * for review, clips are made, a video is exported, a run fails, a static ad
 * clone is done, a batch has made its runs — so an agent need not poll. Each
 * POST is signed with the endpoint's secret, shown once.
 */
export function WebhooksSection() {
  const [view, setView] = useState<View | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>({ url: '', description: '', events: [] });
  const [editing, setEditing] = useState<{ id: string; draft: Draft } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ title: string; secret: string } | null>(null);
  const [publicUrl, setPublicUrl] = useState('');

  function take(j: Partial<View>) {
    if (j.endpoints && j.events) {
      setView({ endpoints: j.endpoints, events: j.events, publicUrl: j.publicUrl ?? view?.publicUrl ?? '' });
      if (j.publicUrl) setPublicUrl(j.publicUrl);
    }
  }

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/webhooks', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: View | null) => {
        if (!alive || !j) return;
        setView(j);
        setPublicUrl(j.publicUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function refresh() {
    const { ok, j } = await call('/api/settings/webhooks', 'GET');
    if (ok) take(j);
  }

  function startAdding() {
    setDraft({ url: '', description: '', events: view?.events.map((e) => e.type) ?? [] });
    setAdding(true);
  }

  async function create() {
    setBusy('create');
    const { ok, j } = await call('/api/settings/webhooks', 'POST', draft);
    setBusy(null);
    if (!ok) return toast(String(j.error ?? 'Could not add the webhook.'), { tone: 'error' });
    take(j);
    setAdding(false);
    setSecret({ title: 'Webhook added', secret: String(j.secret) });
  }

  async function patch(ep: Endpoint, body: Partial<Draft & { enabled: boolean }>, done?: string) {
    setBusy(`patch:${ep.id}`);
    const { ok, j } = await call(`/api/settings/webhooks/${ep.id}`, 'PATCH', body);
    setBusy(null);
    if (!ok) {
      toast(String(j.error ?? 'Could not save.'), { tone: 'error' });
      return false;
    }
    take(j);
    if (done) toast(done, { tone: 'success' });
    return true;
  }

  async function test(ep: Endpoint) {
    setBusy(`test:${ep.id}`);
    const { ok, j } = await call(`/api/settings/webhooks/${ep.id}/test`, 'POST');
    setBusy(null);
    if (!ok) return toast(String(j.error ?? 'Could not send.'), { tone: 'error' });
    take(j);
    const r = j.result as { ok: boolean; statusCode: number | null; ms: number; error: string | null };
    setOpen(ep.id);
    if (r.ok) toast(`Test delivered — ${r.statusCode} in ${r.ms} ms.`, { tone: 'success' });
    else toast(`Test failed: ${r.error ?? r.statusCode}`, { tone: 'error' });
  }

  async function rotate(ep: Endpoint) {
    const ok = await confirmDialog({
      title: 'Make a new secret?',
      message: 'The old secret stops signing at once: the receiver must switch to the new one, or it will refuse the next events.',
      confirmLabel: 'New secret',
      danger: true,
    });
    if (!ok) return;
    const { ok: done, j } = await call(`/api/settings/webhooks/${ep.id}/rotate`, 'POST');
    if (!done) return toast(String(j.error ?? 'Could not make a new secret.'), { tone: 'error' });
    setSecret({ title: 'New signing secret', secret: String(j.secret) });
  }

  async function remove(ep: Endpoint) {
    const ok = await confirmDialog({
      title: 'Delete this webhook?',
      message: `${ep.url} gets no more events, and its delivery log is removed.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const { ok: done, j } = await call(`/api/settings/webhooks/${ep.id}`, 'DELETE');
    if (!done) return toast(String(j.error ?? 'Could not delete.'), { tone: 'error' });
    take(j);
    toast('Webhook deleted.', { tone: 'success' });
  }

  async function savePublicUrl() {
    setBusy('public');
    const { ok, j } = await call('/api/settings/webhooks', 'PATCH', { publicUrl });
    setBusy(null);
    if (!ok) return toast(String(j.error ?? 'Could not save.'), { tone: 'error' });
    take(j);
    toast('Saved.', { tone: 'success' });
  }

  const labelOf = (t: string) => view?.events.find((e) => e.type === t)?.label ?? t;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Webhooks"
          description={
            <>
              Tell an AI agent or any system when work finishes, instead of it polling the API. Each event is a signed JSON <code className="text-ink-2">POST</code>; one
              that fails is tried again after 10 s, 1 min and 5 min. For a chat notice (Telegram, Discord) use Notifications instead.
            </>
          }
          actions={
            !adding &&
            view && (
              <Button size="sm" variant="primary" onClick={startAdding}>
                New webhook
              </Button>
            )
          }
        />

        {adding && view && (
          <div className="mb-4 space-y-3 rounded-control border border-line bg-subtle p-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <Field label="URL" hint="http:// or https:// — an address on this network works too.">
                <Input
                  controlSize="sm"
                  autoComplete="off"
                  placeholder="https://agent.example.com/ct-webhook"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  data-autofocus
                />
              </Field>
              <Field label="Description" hint="Optional, e.g. the agent it reaches.">
                <Input controlSize="sm" maxLength={200} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </Field>
            </div>
            <EventPicker events={view.events} value={draft.events} onChange={(events) => setDraft({ ...draft, events })} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy === 'create' || !draft.url.trim()} onClick={() => void create()}>
                Add webhook
              </Button>
            </div>
          </div>
        )}

        {!view ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : !view.endpoints.length ? (
          <p className="text-body text-ink-3">No webhooks yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {view.endpoints.map((ep) => (
              <li key={ep.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1 basis-[240px]">
                    <p className="truncate font-mono text-[13.5px] text-ink" title={ep.url}>
                      {ep.url}
                    </p>
                    <p className="mt-0.5 text-[13px] text-ink-3">
                      {ep.description ? `${ep.description} · ` : ''}
                      {ep.lastDelivery ? (
                        <>
                          last {ep.lastDelivery.eventType} {ep.lastDelivery.ok ? 'delivered' : 'failed'} {when(ep.lastDelivery.at)}
                        </>
                      ) : (
                        'nothing sent yet'
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {ep.lastDelivery && <DeliveryBadge d={ep.lastDelivery} />}
                    <Switch
                      checked={ep.enabled}
                      disabled={busy === `patch:${ep.id}`}
                      onChange={(on) => void patch(ep, { enabled: on }, on ? 'Webhook on.' : 'Webhook off — no events are sent to it.')}
                      label={<span className="sr-only">Enabled</span>}
                    />
                    <Button size="sm" variant="secondary" disabled={busy === `test:${ep.id}`} onClick={() => void test(ep)}>
                      Send test
                    </Button>
                    <Menu
                      label={`Actions for ${ep.url}`}
                      items={[
                        { label: 'Edit', onSelect: () => setEditing({ id: ep.id, draft: { url: ep.url, description: ep.description, events: ep.events } }) },
                        { label: open === ep.id ? 'Hide deliveries' : 'Recent deliveries', onSelect: () => setOpen(open === ep.id ? null : ep.id) },
                        { label: 'New secret', onSelect: () => void rotate(ep) },
                        'divider',
                        { label: 'Delete', danger: true, onSelect: () => void remove(ep) },
                      ]}
                    />
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap gap-1.5">
                  {!ep.enabled && <Badge tone="neutral">Off</Badge>}
                  {ep.events.length ? (
                    ep.events.map((t) => (
                      <Badge key={t} tone="accent" title={labelOf(t)}>
                        {t}
                      </Badge>
                    ))
                  ) : (
                    <Badge tone="warn">No events — only tests reach it</Badge>
                  )}
                </div>

                {editing?.id === ep.id && (
                  <div className="mt-3 space-y-3 rounded-control border border-line bg-subtle p-4">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                      <Field label="URL">
                        <Input controlSize="sm" value={editing.draft.url} onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, url: e.target.value } })} />
                      </Field>
                      <Field label="Description">
                        <Input
                          controlSize="sm"
                          maxLength={200}
                          value={editing.draft.description}
                          onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, description: e.target.value } })}
                        />
                      </Field>
                    </div>
                    <EventPicker events={view.events} value={editing.draft.events} onChange={(events) => setEditing({ ...editing, draft: { ...editing.draft, events } })} />
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy === `patch:${ep.id}` || !editing.draft.url.trim()}
                        onClick={() => void patch(ep, editing.draft, 'Saved.').then((ok) => ok && setEditing(null))}
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                )}

                {open === ep.id && (
                  <div className="mt-3 rounded-control border border-line">
                    <div className="flex items-center justify-between border-b border-line px-3 py-2">
                      <span className="text-[13px] font-medium text-ink-2">Recent deliveries (last 50)</span>
                      <Button size="sm" variant="ghost" onClick={() => void refresh()}>
                        Refresh
                      </Button>
                    </div>
                    {!ep.deliveries.length ? (
                      <p className="px-3 py-3 text-[13px] text-ink-3">Nothing sent yet — press Send test.</p>
                    ) : (
                      <div role="table" aria-label="Recent deliveries" className="max-h-[320px] overflow-auto text-[13px]">
                        {ep.deliveries.map((d) => (
                          <div
                            role="row"
                            key={d.id}
                            className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-b border-line px-3 py-2 last:border-0 sm:grid-cols-[64px_minmax(0,1fr)_70px_64px_minmax(0,170px)]"
                          >
                            <span role="cell">
                              <DeliveryBadge d={d} />
                            </span>
                            <span role="cell" className="min-w-0 truncate">
                              <code className="text-ink">{d.eventType}</code>
                              {d.error && <span className="text-danger"> · {d.error}</span>}
                            </span>
                            <span role="cell" className="text-ink-3">
                              try {d.attempt}
                            </span>
                            <span role="cell" className="hidden text-ink-3 sm:block">
                              {d.ms} ms
                            </span>
                            <span role="cell" className="col-span-3 text-ink-3 sm:col-span-1">
                              {when(d.at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Public URL"
          description="The address the links in each event start with (the page, the API, the file). Use the address the receiver can reach — this app on the network or a VPS, not localhost, when the receiver is on another computer."
        />
        <div className="flex flex-wrap gap-2">
          <Input
            controlSize="sm"
            className="min-w-0 flex-1 basis-[240px] font-mono"
            aria-label="Public URL"
            value={publicUrl}
            onChange={(e) => setPublicUrl(e.target.value)}
            placeholder="http://localhost:3000"
          />
          <Button size="sm" variant="secondary" disabled={busy === 'public' || !publicUrl.trim() || publicUrl === view?.publicUrl} onClick={() => void savePublicUrl()}>
            Save
          </Button>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Verify the signature"
          description={
            <>
              Every POST carries <code className="text-ink-2">X-CT-Event</code>, <code className="text-ink-2">X-CT-Delivery</code> (the event id, the same on every retry)
              and <code className="text-ink-2">X-CT-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, where v1 is the HMAC-SHA256 of{' '}
              <code className="text-ink-2">&quot;&lt;t&gt;.&lt;raw body&gt;&quot;</code> with the webhook&apos;s secret. Answer 2xx within 10 s.
            </>
          }
          actions={
            <Button size="sm" variant="ghost" onClick={() => void copy(VERIFY_SNIPPET, 'Snippet copied.')}>
              Copy
            </Button>
          }
        />
        <pre className="max-h-[360px] overflow-auto rounded-control border border-line bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink-2">{VERIFY_SNIPPET}</pre>
        <p className="mb-1.5 mt-4 text-[13.5px] font-medium text-ink-2">An event</p>
        <pre className="max-h-[300px] overflow-auto rounded-control border border-line bg-subtle p-3 font-mono text-[12px] leading-relaxed text-ink-2">{EXAMPLE}</pre>
        <p className="mt-3 text-[13px] text-ink-3">
          Events: {view?.events.map((e) => e.type).join(', ') ?? '…'}, and <code>ping</code> from Send test. All payload shapes are in the{' '}
          <a className="text-ink-2 underline underline-offset-2 hover:text-ink" href="/docs" target="_blank" rel="noopener">
            API docs
          </a>{' '}
          under Webhooks.
        </p>
      </Card>

      <Modal
        open={Boolean(secret)}
        onClose={() => setSecret(null)}
        title={secret?.title ?? ''}
        description="Copy the signing secret now: it is shown only this once. Lost it? Make a new secret from the webhook's menu."
        width={600}
        footer={
          <Button variant="primary" onClick={() => secret && void copy(secret.secret, 'Secret copied.')}>
            Copy secret
          </Button>
        }
      >
        {secret && (
          <div className="space-y-3">
            <Input readOnly value={secret.secret} className="font-mono" aria-label="Signing secret" onFocus={(e) => e.currentTarget.select()} />
            <Notice tone="warn">Anyone with this secret can forge events to your receiver. Keep it in the receiver&apos;s settings, not in shared code or chats.</Notice>
          </div>
        )}
      </Modal>
    </div>
  );
}
