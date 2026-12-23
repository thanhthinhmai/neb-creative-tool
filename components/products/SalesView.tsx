'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, Empty, Field, Input, Menu, Modal, Notice, Select, Table, Td, Th, confirmDialog, toast } from '@/components/ui';
import type { SalesRow, SalesShop, SalesView as View } from '@/lib/sales/store';
import type { SalesGroup } from '@/lib/sales/score';
import { sourceLabel } from '@/lib/sales/sources';

const GROUP: Record<SalesGroup, { label: string; tone: 'success' | 'accent' | 'warn' | 'danger' | 'neutral'; about: string }> = {
  rising: { label: 'Rising', tone: 'success', about: 'Clearly more orders than its usual week' },
  steady: { label: 'Steady', tone: 'accent', about: 'At least 5 orders a week, no clear change' },
  fading: { label: 'Fading', tone: 'warn', about: 'Half its usual orders or fewer' },
  quiet: { label: 'Few orders', tone: 'neutral', about: 'Under 5 orders this week: too few to say' },
  refunds: { label: 'Many refunds', tone: 'danger', about: '20% or more of the units came back' },
  out: { label: 'Sold out', tone: 'danger', about: 'Cannot be bought now' },
};

async function send(url: string, body?: unknown, method = 'POST') {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const j = res ? ((await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string }) : { error: 'The app did not answer.' };
  return { ok: Boolean(res?.ok), status: res?.status ?? 0, j };
}

const money = (r: SalesRow) => (r.revenue?.length ? r.revenue.map((x) => `${Math.round(x.amount).toLocaleString('en-US')}${x.currency ? ` ${x.currency}` : ''}`).join(' + ') : '—');
const usual = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('en-US');

/** Why it is suggested, in one line. */
function why(r: SalesRow): string {
  const sold = `${r.orders} order${r.orders === 1 ? '' : 's'} in 7 days`;
  const against = r.usual === null ? '' : r.usual < 1 ? ', almost none before' : r.group === 'steady' ? '' : `, usually ${usual(r.usual)}`;
  return `${sold}${against} · ${r.videos ? `${r.videos} video${r.videos === 1 ? '' : 's'}` : 'no video'} in 30 days`;
}

/** /products?tab=sales: what sells, and which products to make videos for (lib/sales). */
export function SalesView({ view, first, owner, library }: { view: View; /** Keys of the rows to suggest, best first. */ first: string[]; owner: boolean; library: { id: string; name: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [asking, setAsking] = useState<SalesRow | null>(null);
  const [linking, setLinking] = useState<SalesRow | null>(null);
  const own = view.shops.filter((s) => s.source === 'own');
  const [group, setGroup] = useState<SalesGroup | 'all'>('all');

  // Read in the background after the sales: the page fills in when it is done.
  useEffect(() => {
    if (!view.sourcesReading) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [view.sourcesReading, router]);

  async function act(key: string, body: unknown, done?: string) {
    setBusy(key);
    const { ok, j } = await send('/api/sales/items', body);
    setBusy(null);
    if (!ok) {
      toast.error(j.error ?? 'Could not do it.');
      return null;
    }
    if (done) toast.success(done);
    router.refresh();
    return j;
  }
  async function makeVideo(r: SalesRow, link?: string) {
    setBusy(r.key);
    const { ok, status, j } = await send('/api/sales/items', { action: 'library', itemIds: r.itemIds, link });
    setBusy(null);
    if (ok) return router.push(`/create/batch?products=${j.productId}`);
    // Its shop does not tell where its page is (Etsy, a CSV): the person does.
    if (status === 422 && !link) return setAsking(r);
    toast.error(j.error ?? 'Could not do it.');
  }
  async function sync() {
    setBusy('sync');
    const { ok, j } = await send('/api/sales/sync');
    setBusy(null);
    if (ok) toast.success('Sales read.');
    else toast.error(j.error ?? 'Could not read the shops.');
    router.refresh();
  }
  async function forgetOwn() {
    const ok = await confirmDialog({ title: `Remove the numbers of ${own.length} shops of your order system?`, message: 'Their sales are deleted from this app, and read again while it is connected. Library products and videos stay.', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    const done = await Promise.all(own.map((s) => send(`/api/sales/shops/${s.id}`, undefined, 'DELETE')));
    if (done.some((d) => !d.ok)) toast.error('Some could not be removed.');
    router.refresh();
  }
  async function forget(s: SalesShop) {
    const ok = await confirmDialog({ title: `Remove the numbers of “${s.shop}”?`, message: 'Its sales are deleted from this app. Library products and videos stay.', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    const { ok: done, j } = await send(`/api/sales/shops/${s.id}`, undefined, 'DELETE');
    if (!done) return toast.error(j.error ?? 'Could not remove it.');
    router.refresh();
  }

  const suggested = first.flatMap((k) => view.rows.filter((r) => r.key === k));
  // Columns nothing is known for are not drawn.
  const stock = view.rows.some((r) => r.stock !== null);
  const sources = view.rows.some((r) => r.sources.length);
  const shown = view.rows.filter((r) => group === 'all' || r.group === group);
  const buttons = owner && (
    <>
      <Button size="sm" variant="secondary" onClick={() => setImporting(true)}>
        Import CSV
      </Button>
      {view.connected ? (
        <Button size="sm" variant="primary" onClick={() => void sync()} disabled={busy !== null}>
          {busy === 'sync' ? 'Reading…' : 'Read sales now'}
        </Button>
      ) : (
        <Button size="sm" variant="primary" href="/settings?tab=sales">
          Connect a shop
        </Button>
      )}
    </>
  );

  return (
    <div className="space-y-5">
      {view.shops.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <ul className="mr-auto space-y-1 text-[13.5px] text-ink-3">
            {own.length > 0 && (
              <li className="flex flex-wrap items-center gap-2">
                <span className="text-ink-2" title={own.map((s) => s.shop).join(', ')}>
                  Your order system, {own.length} shop{own.length === 1 ? '' : 's'}
                </span>
                {own[0].firstDay} to {own[0].lastDay}
                {owner && (
                  <button type="button" className="underline hover:text-ink" onClick={() => void forgetOwn()} aria-label="Remove the numbers of your order system">
                    Remove
                  </button>
                )}
              </li>
            )}
            {view.shops.filter((s) => s.source !== 'own').map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2">
                <span className="text-ink-2">{s.shop}</span>
                {s.lastDay ? `${s.firstDay} to ${s.lastDay}` : 'not read yet'}
                {s.source === 'csv' && <Badge>CSV</Badge>}
                {owner && (
                  <button type="button" className="underline hover:text-ink" onClick={() => void forget(s)} aria-label={`Remove the numbers of ${s.shop}`}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          {buttons}
        </div>
      )}
      {view.ownError && (
        <Notice tone="warn" title="Your order system could not be read">
          {view.ownError} {own.length ? 'The numbers below are from the last good read.' : ''}
        </Notice>
      )}
      {view.shops
        .filter((s) => s.error)
        .map((s) => (
          <Notice key={s.id} tone="warn" title={`${s.shop} could not be read`}>
            {s.error} {s.lastDay ? 'The numbers below are from the last good read.' : ''}
          </Notice>
        ))}

      {!view.rows.length ? (
        <Empty title="No sales yet" action={<div className="flex gap-2">{buttons}</div>}>
          {owner
            ? 'Connect your order system or a Shopify store, or import a sales CSV, to see which products deserve a video.'
            : 'The owner connects a store or imports sales; then the products that deserve a video show here.'}
        </Empty>
      ) : (
        <>
          <section>
            <h2 className="mb-2 text-subsection text-ink">Make videos for these</h2>
            {suggested.length ? (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {suggested.map((r) => (
                  <Card key={r.key} className="flex min-w-0 flex-col gap-3">
                    <div className="flex-1">
                      <div className="flex items-start gap-2">
                        <p className="line-clamp-2 min-w-0 flex-1 font-medium text-ink" title={r.title}>
                          {r.title}
                        </p>
                        <Badge tone={GROUP[r.group].tone}>{GROUP[r.group].label}</Badge>
                      </div>
                      <p className="mt-1 text-[13.5px] text-ink-3">{why(r)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="primary" onClick={() => void makeVideo(r)} disabled={busy !== null}>
                        {busy === r.key ? 'Opening…' : 'Make a video'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void act(r.key, { action: 'hide', itemIds: r.itemIds }, 'Not suggested for two weeks.')} disabled={busy !== null}>
                        Not now
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            ) : (
              <p className="text-body text-ink-3">Nothing to suggest now: what sells has recent videos, or too few orders to say.</p>
            )}
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h2 className="mr-auto text-subsection text-ink">What sold</h2>
              <Select controlSize="sm" className="w-48" value={group} onChange={(e) => setGroup(e.target.value as SalesGroup | 'all')} aria-label="Show">
                <option value="all">All ({view.rows.length})</option>
                {(Object.keys(GROUP) as SalesGroup[]).map((g) => (
                  <option key={g} value={g}>
                    {GROUP[g].label} ({view.rows.filter((r) => r.group === g).length})
                  </option>
                ))}
              </Select>
            </div>
            {(view.sources.length > 0 || view.sourcesReading) && (
              <p className="mb-2 text-caption text-ink-3">
                {view.sources.length > 0 && `Orders came from, 30 days: ${view.sources.map((s) => `${sourceLabel(s.source)} ${s.orders.toLocaleString('en-US')}`).join(' · ')}`}
                {view.sourcesReading && `${view.sources.length ? '. ' : ''}Reading where orders came from, this takes some minutes.`}
              </p>
            )}
            <div className="rounded-card border border-line bg-surface">
              <Table>
                <thead>
                  <tr>
                    <Th>Product</Th>
                    <Th>State</Th>
                    <Th numeric>Orders, 7 days</Th>
                    <Th numeric>Usual week</Th>
                    {owner && <Th numeric>Revenue, 7 days</Th>}
                    {stock && <Th numeric>Stock</Th>}
                    {sources && <Th title="Of the orders whose source your order system knows">Came from, 30 days</Th>}
                    <Th numeric>Videos, 30 days</Th>
                    <Th className="w-12" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.key}>
                      <Td className="max-w-[340px] py-2">
                        <span className="block truncate text-ink" title={r.title}>
                          {r.title}
                        </span>
                        <span className="block truncate text-caption text-ink-3">
                          {r.shops.join(', ')}
                          {r.productId ? ' · in the library' : ''}
                          {r.hidden ? ' · not suggested for now' : ''}
                        </span>
                      </Td>
                      <Td className="py-2">
                        <Badge tone={GROUP[r.group].tone} title={GROUP[r.group].about}>
                          {GROUP[r.group].label}
                          {r.group === 'refunds' ? ` ${Math.round(r.refundShare * 100)}%` : ''}
                        </Badge>
                      </Td>
                      <Td numeric>{r.orders}</Td>
                      <Td numeric>{r.usual === null ? <span title="Fewer than 14 days read before the last 7">—</span> : usual(r.usual)}</Td>
                      {owner && <Td numeric>{money(r)}</Td>}
                      {stock && <Td numeric>{r.stock ?? '—'}</Td>}
                      {sources && (
                        <Td className="py-2 text-[13.5px]" title={r.sources.map((s) => `${sourceLabel(s.source)} ${s.orders}`).join(', ')}>
                          {r.sources.slice(0, 2).map((s) => `${sourceLabel(s.source)} ${s.orders}`).join(' · ') || '—'}
                          {r.sources.length > 2 && <span className="text-ink-3"> +{r.sources.length - 2}</span>}
                        </Td>
                      )}
                      <Td numeric>{r.videos}</Td>
                      <Td className="py-2">
                        <Menu
                          label={`More for ${r.title}`}
                          items={[
                            { label: 'Make a video', onSelect: () => void makeVideo(r) },
                            ...(r.link ? [{ label: 'Open its page', onSelect: () => window.open(r.link!, '_blank', 'noopener') }] : []),
                            { label: 'Same as a library product…', onSelect: () => setLinking(r) },
                            r.hidden
                              ? { label: 'Suggest it again', onSelect: () => void act(r.key, { action: 'show', itemIds: r.itemIds }) }
                              : { label: 'Not now', onSelect: () => void act(r.key, { action: 'hide', itemIds: r.itemIds }, 'Not suggested for two weeks.') },
                          ]}
                        />
                      </Td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <Td colSpan={6 + [owner, stock, sources].filter(Boolean).length} className="text-ink-3">
                        No product in this state.
                      </Td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
            <p className="mt-2 text-[13px] text-ink-3">
              {view.left ? `${view.left.toLocaleString('en-US')} more products with few orders are not listed. ` : ''}Counted in orders, full days only. A usual week is the average of the 28 days before. What sells may sell because of ads or a season: look before you make videos.
            </p>
          </section>
        </>
      )}

      {importing && <ImportDialog shops={view.shops.filter((s) => s.source === 'csv').map((s) => s.shop)} onClose={() => setImporting(false)} />}
      {asking && (
        <AskLink
          title={asking.title}
          onClose={() => setAsking(null)}
          onLink={(link) => {
            const r = asking;
            setAsking(null);
            void makeVideo(r, link);
          }}
        />
      )}
      {linking && (
        <LinkDialog
          row={linking}
          library={library}
          onClose={() => setLinking(null)}
          onPick={(productId) => {
            const r = linking;
            setLinking(null);
            void act(r.key, { action: 'link', itemIds: r.itemIds, productId }, 'Saved.');
          }}
        />
      )}
    </div>
  );
}

function AskLink({ title, onClose, onLink }: { title: string; onClose: () => void; onLink: (link: string) => void }) {
  const [link, setLink] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      width={520}
      title="Its page in your shop"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!/^https?:\/\/\S+\.\S+/.test(link.trim())} onClick={() => onLink(link.trim())}>
            Go on
          </Button>
        </>
      }
    >
      <Field label={title} hint="The page where it is sold: its photos and facts are read from there. The video to follow is chosen in the next step.">
        <Input controlSize="sm" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" />
      </Field>
    </Modal>
  );
}

function LinkDialog({ row, library, onClose, onPick }: { row: SalesRow; library: { id: string; name: string }[]; onClose: () => void; onPick: (id: string | null) => void }) {
  const [id, setId] = useState(row.productId ?? '');
  return (
    <Modal
      open
      onClose={onClose}
      width={520}
      title="Same as a library product"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onPick(id || null)}>
            Save
          </Button>
        </>
      }
    >
      <Field label={row.title} hint="Products sold in several shops and tied to one library product are counted together.">
        <Select controlSize="sm" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">None</option>
          {library.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </Field>
    </Modal>
  );
}

function ImportDialog({ shops, onClose }: { shops: string[]; onClose: () => void }) {
  const router = useRouter();
  const [shop, setShop] = useState(shops[0] ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [dateOrder, setDateOrder] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const { ok, j } = await send('/api/sales/import', { shop, csv: await file.text(), dateOrder });
    setBusy(false);
    if (!ok) return setError(j.error ?? 'Could not import it.');
    const left = [j.cancelled ? `${j.cancelled} cancelled` : '', j.unread ? `${j.unread} not readable` : ''].filter(Boolean).join(', ');
    toast.success(`${j.products} products, ${j.firstDay} to ${j.lastDay}${left ? `. Rows left out: ${left}` : ''}.`);
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title="Import a sales CSV"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void run()} disabled={busy || !file || !shop.trim()}>
            {busy ? 'Reading…' : 'Import'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Where these sales are from" hint="Use the same name each time: days imported again are replaced, not added.">
          <Input controlSize="sm" value={shop} onChange={(e) => setShop(e.target.value)} placeholder="Etsy" list="sales-shops" />
        </Field>
        <datalist id="sales-shops">
          {shops.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <Field label="File" hint="One row per item sold, with a date, a product or SKU and a quantity (total and order number help). Best with the last 5 weeks. Buyer columns are not kept.">
          <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-[13.5px]" />
        </Field>
        <Field label="Dates like 03/04/2026 are">
          <Select controlSize="sm" value={dateOrder} onChange={(e) => setDateOrder(e.target.value)}>
            <option value="auto">Work it out from the file</option>
            <option value="mdy">Month first (March 4)</option>
            <option value="dmy">Day first (3 April)</option>
          </Select>
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <p className="text-[13px] text-ink-3">
          A Shopify store is better <Link href="/settings?tab=sales" className="underline">connected</Link>: it is then read by itself.
        </p>
      </div>
    </Modal>
  );
}
