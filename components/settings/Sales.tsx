'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, CardHeader, Field, Input, confirmDialog, toast } from '@/components/ui';

interface View {
  shopify: { shop: string; key: string; savedAt: number; check: { at: number; ok: boolean; name?: string; error?: string } | null } | null;
  own: { address: string; key: string; savedAt: number; check: { at: number; ok: boolean; stores: boolean; etsy: boolean; error?: string } | null; linkExtra: string; /** It tells where buyers came from. */ sources: boolean; /** Only of the orders credited to someone. */ credited: boolean } | null;
}

/** Settings › Sales: where orders are read from to say which products sell (lib/sales): the person's own order system and a Shopify store. */
export function SalesSection() {
  const [v, setV] = useState<View | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [f, setF] = useState({ shop: '', clientId: '', clientSecret: '', token: '' });
  const [old, setOld] = useState(false);
  const [ownKey, setOwnKey] = useState('');
  const [address, setAddress] = useState('');
  const [ownEditing, setOwnEditing] = useState(false);
  const [extra, setExtra] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/sales', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: View | null) => alive && j && setV(j))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function post(body: Record<string, unknown>) {
    setBusy(String(body.action));
    const res = await fetch('/api/settings/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = ((await res?.json().catch(() => null)) ?? {}) as Partial<View> & { error?: string };
    setBusy(null);
    if (!res?.ok) {
      toast.error(j.error ?? 'Could not save.');
      return false;
    }
    setV({ shopify: j.shopify ?? null, own: j.own ?? null });
    const own = body.source === 'own';
    const c = own ? j.own?.check : j.shopify?.check;
    if (body.action === 'link') toast.success('Saved.');
    else if (body.action !== 'clear') {
      if (c?.ok) toast.success(own ? 'The key works.' : `Works: ${j.shopify?.check?.name}.`);
      else toast.error(c?.error ?? 'It was refused.');
    }
    return true;
  }
  async function save() {
    const key = old ? { token: f.token } : { clientId: f.clientId, clientSecret: f.clientSecret };
    if (await post({ action: 'save', shop: f.shop, ...key })) {
      setEditing(false);
      setF({ shop: '', clientId: '', clientSecret: '', token: '' });
    }
  }
  async function remove() {
    const ok = await confirmDialog({ title: 'Disconnect this store?', message: 'Its key is deleted from this computer and its sales are no longer read. Numbers already read stay on Products › Best sellers.', confirmLabel: 'Disconnect', danger: true });
    if (ok) await post({ action: 'clear' });
  }

  async function saveOwn() {
    if (await post({ source: 'own', action: 'save', address, apiKey: ownKey })) {
      setOwnKey('');
      setOwnEditing(false);
    }
  }
  async function removeOwn() {
    const ok = await confirmDialog({ title: 'Disconnect your order system?', message: 'Its key is deleted from this computer and its orders are no longer read. Numbers already read stay on Products › Best sellers.', confirmLabel: 'Disconnect', danger: true });
    if (ok) await post({ source: 'own', action: 'clear' });
  }

  const n = v?.own ?? null;
  const s = v?.shopify ?? null;
  const input = (k: keyof typeof f, secret = false) => ({
    controlSize: 'sm' as const,
    value: f[k],
    autoComplete: 'off',
    type: secret ? 'password' : 'text',
    onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Your order system" description="For a system of your own that gathers the orders of your stores and Etsy shops and has an API. Reads them to suggest which products to make videos for. Read only; of each order only the product, the day and the quantity are kept, nothing about the buyer." />
        {!v ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : n && !ownEditing ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-subtle px-3 py-2">
              {n.check?.ok ? <Badge tone="success">Works</Badge> : <Badge tone="danger">Refused</Badge>}
              <span className="min-w-0 flex-1 basis-[220px] truncate text-[13.5px] text-ink-2">
                {n.address} · {n.key}
                {n.check?.ok ? ` · reads ${[n.check.stores && 'store orders', n.check.etsy && 'Etsy orders'].filter(Boolean).join(' and ')}` : ''}
              </span>
              <Button size="sm" variant="ghost" onClick={() => void post({ source: 'own', action: 'check' })} disabled={busy !== null}>
                Check
              </Button>
              <Button size="sm" variant="ghost" onClick={() => {
                  setAddress(n.address);
                  setOwnEditing(true);
                }}>
                Replace
              </Button>
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => void removeOwn()} aria-label="Disconnect your order system">
                Disconnect
              </Button>
            </div>
            {n.check && !n.check.ok && <p className="text-[13px] text-danger">{n.check.error}</p>}
            {n.sources && (n.credited || n.linkExtra) && (
              <Field label="Add to the product links of videos (optional)" hint="When your system credits an order to someone by a code in the link, type it as in the link, like ref=anna: orders credited to nobody may not tell where they came from.">
                <div className="flex gap-2">
                  <Input controlSize="sm" autoComplete="off" value={extra ?? n.linkExtra} onChange={(e) => setExtra(e.target.value)} placeholder="ref=anna" aria-label="Add to the product links of videos" />
                  <Button size="sm" variant="secondary" disabled={busy !== null || extra === null || extra.trim() === n.linkExtra} onClick={() => void post({ source: 'own', action: 'link', linkExtra: extra }).then((ok) => ok && setExtra(null))}>
                    Save
                  </Button>
                </div>
              </Field>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="API address" hint="Where its API answers. The format it has to answer in is in the Guide, under Products.">
              <Input controlSize="sm" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://api.example.com/v1" />
            </Field>
            <Field label="API key" hint="Of an account that may see orders.">
              <Input controlSize="sm" type="password" autoComplete="off" value={ownKey} onChange={(e) => setOwnKey(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void saveOwn()} disabled={busy !== null || !address.trim() || !ownKey.trim()}>
                Save and check key
              </Button>
              {ownEditing && (
                <Button size="sm" variant="ghost" onClick={() => setOwnEditing(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="Shopify" description="Reads how many of each product were ordered, to suggest which to make videos for. Read only; customers' names, addresses and emails are never asked for." />
        {!v ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : s && !editing ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-subtle px-3 py-2">
              {s.check?.ok ? <Badge tone="success">Works</Badge> : <Badge tone="danger">Refused</Badge>}
              <span className="min-w-0 flex-1 basis-[220px] truncate text-[13.5px] text-ink-2">
                {s.shop} · {s.key}
              </span>
              <Button size="sm" variant="ghost" onClick={() => void post({ action: 'check' })} disabled={busy !== null}>
                {busy === 'check' ? 'Checking…' : 'Check'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setF({ ...f, shop: s.shop });
                  setEditing(true);
                }}
              >
                Replace
              </Button>
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove()}>
                Disconnect
              </Button>
            </div>
            {s.check && !s.check.ok && <p className="text-[13px] text-danger">{s.check.error}</p>}
            <p className="text-[13px] text-ink-3">
              Read twice a day while the app runs. See <Link href="/products?tab=sales" className="underline">Products › Best sellers</Link>.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Store address" hint="The myshopify.com one, from Shopify admin › Settings › Domains.">
              <Input {...input('shop')} placeholder="my-store.myshopify.com" />
            </Field>
            {old ? (
              <Field label="Access token">
                <Input {...input('token', true)} placeholder="shpat_…" />
              </Field>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Client ID">
                  <Input {...input('clientId')} />
                </Field>
                <Field label="Client secret">
                  <Input {...input('clientSecret', true)} />
                </Field>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void save()} disabled={busy !== null || !f.shop.trim() || (old ? !f.token.trim() : !f.clientId.trim() || !f.clientSecret.trim())}>
                {busy === 'save' ? 'Checking…' : 'Save and check'}
              </Button>
              {editing && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              )}
              <button type="button" className="text-[13px] text-ink-3 underline hover:text-ink" onClick={() => setOld(!old)}>
                {old ? 'Use a Client ID and secret' : 'I have an older access token (shpat_…)'}
              </button>
            </div>
            <p className="text-[13px] text-ink-3">Kept encrypted on this computer and never shown again.</p>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="How to get the Client ID and secret" />
        <ol className="list-decimal space-y-1.5 pl-5 text-body text-ink-2">
          <li>
            Open <b>dev.shopify.com</b> with the account that owns the store, then <b>Apps › Create app › Start from Dev Dashboard</b>.
          </li>
          <li>
            In the version form, put <b>read_orders,read_products</b> in Scopes and press <b>Release</b>.
          </li>
          <li>
            In the app’s access requests, ask for <b>Protected customer data access</b> (Shopify counts orders as such). Leave name, address, phone and email out.
          </li>
          <li>
            Press <b>Install app</b> and choose the store.
          </li>
          <li>
            Copy the Client ID and secret from the app’s <b>Settings</b> into the fields above.
          </li>
        </ol>
      </Card>
      <Card>
        <CardHeader title="Etsy, TikTok Shop, Amazon and others" />
        <p className="text-body text-ink-2">
          Export the sales as CSV and import them on <Link href="/products?tab=sales" className="underline">Products › Best sellers</Link>.
        </p>
      </Card>
    </div>
  );
}
