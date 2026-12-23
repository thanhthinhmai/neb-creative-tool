'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Empty,
  Field,
  Input,
  Notice,
  PageHeader,
  PageShell,
  Select,
  Spinner,
  Textarea,
  buttonClass,
  confirmDialog,
  toast,
} from '@/components/ui';
import { ChannelMultiSelect, ChannelsGroup, useOwnChannels } from '@/components/channels/ChannelPicker';
import { LibraryPicker, type LibraryItem } from '@/components/products/LibraryPicker';

interface Template {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  productKind?: string | null;
  adKind?: string;
}
interface Row {
  key: number;
  productName: string;
  link: string;
  facts: string;
  photos: File[];
  /** This product's channels; null = the batch's. */
  channels: string[] | null;
}
interface BatchRow {
  id: string;
  name: string;
  status: string;
  products: number;
  created: number;
  failed: number;
  createdAt: string;
}

let next = 1;
const blank = (): Row => ({ key: next++, productName: '', link: '', facts: '', photos: [], channels: null });

/**
 * One template for many products (/create/batch): a row per product — a link
 * (title and photos read from the page) or a name with photos. The total
 * estimate is shown and confirmed before anything starts; each product then
 * becomes its own video that stops at its frame review.
 */
export function BatchCreate() {
  const router = useRouter();
  const params = useSearchParams();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [templateId, setTemplateId] = useState(params.get('template') ?? '');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  // Our channels every video is meant for (a product may have its own).
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const ownChannels = useOwnChannels();
  const [rows, setRows] = useState<Row[]>([blank(), blank()]);
  const [estimate, setEstimate] = useState<{ perVideo: number; total: number; lines: { label: string; detail: string; credits: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/social/templates', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setTemplates(j?.templates ?? []))
      .catch(() => setTemplates([]));
    void fetch('/api/social/batches', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setBatches(j.batches))
      .catch(() => {});
  }, []);

  const filled = useMemo(() => rows.filter((r) => r.productName.trim() || r.link.trim()), [rows]);
  const [library, setLibrary] = useState<(LibraryItem & { facts: string })[] | null>(null);
  function openLibrary() {
    void fetch('/api/products', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setLibrary(j?.products ?? []))
      .catch(() => setLibrary([]));
  }
  function addFromLibrary(list: (LibraryItem & { facts: string })[]) {
    setRows((l) => {
      const kept = l.filter((r) => r.productName.trim() || r.link.trim() || r.photos.length);
      const added = list.map((p) => ({ ...blank(), productName: p.productName, link: p.link, facts: p.facts }));
      return [...kept, ...added].slice(0, 20);
    });
  }

  // Opened from Products › Best sellers: ?products=<library ids> fills the rows; nothing starts by itself.
  const wanted = params.get('products') ?? '';
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    void fetch('/api/products', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { products?: (LibraryItem & { facts: string })[] } | null) => {
        const picked = (j?.products ?? []).filter((p) => wanted.split(',').includes(p.id));
        if (alive && picked.length) setRows(picked.slice(0, 20).map((p) => ({ ...blank(), productName: p.productName, link: p.link, facts: p.facts })));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [wanted]);

  useEffect(() => {
    let alive = true;
    if (!templateId || !filled.length) {
      const t = setTimeout(() => alive && setEstimate(null), 0);
      return () => {
        alive = false;
        clearTimeout(t);
      };
    }
    void fetch(`/api/social/batches?estimate=${templateId}&n=${filled.length}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setEstimate(j?.estimate ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [templateId, filled.length]);

  const template = templates?.find((t) => t.id === templateId) ?? null;
  const problems = filled
    .map((r, i) => (!r.photos.length && !/^https?:\/\//.test(r.link.trim()) ? `Product ${i + 1}: add photos or a product link.` : null))
    .filter(Boolean) as string[];

  function update(key: number, change: Partial<Row>) {
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }

  async function start() {
    if (!estimate || !template) return;
    const ok = await confirmDialog({
      title: `Make ${filled.length} videos?`,
      message: `Estimated ${estimate.total.toFixed(2)} in total (${estimate.perVideo.toFixed(2)} each). Each video stops at its frame review — clips are made only after you approve that video's frames.`,
      confirmLabel: 'Start the batch',
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set('templateId', templateId);
    form.set('name', name);
    form.set('confirmTotal', String(estimate.total));
    form.set('options', JSON.stringify({ notes }));
    form.set('items', JSON.stringify(filled.map((r) => ({ productName: r.productName, link: r.link, facts: r.facts, channelIds: r.channels ?? channelIds }))));
    filled.forEach((r, i) => r.photos.forEach((f) => form.append(`photos_${i}`, f)));
    const res = await fetch('/api/social/batches', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not start the batch.');
      if (j.estimate) setEstimate(j.estimate);
      return;
    }
    toast.success('Batch started — the videos are prepared one after another.');
    router.push(`/create/batch/${j.batchId}`);
  }

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Video Ads · batch"
        title="One template, many products"
        description="Each product becomes its own video made from the template. They are prepared one after another and each stops at its frame review — nothing past the frames is made until you approve it."
        back={{ href: '/create', label: 'Video Ads' }}
        actions={
          <Button variant="secondary" href="/create/import">
            Import a file of reference videos
          </Button>
        }
      />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title="Template" description="The recipe every video follows: shots, timing, text and sound." />
            {!templates ? (
              <p className="flex items-center gap-2 text-[13.5px] text-ink-3">
                <Spinner /> Reading templates…
              </p>
            ) : !templates.length ? (
              <Empty action={<Button href="/videos">Open Videos</Button>}>No template yet. Save a finished video as a template first.</Empty>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Template">
                  <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                    <option value="">Choose…</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.productKind ? ` · ${t.productKind}` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Batch name" hint="Optional — each video is named after its product.">
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={template ? `${template.name} · batch` : ''} />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Notes for every video" hint="Optional: what is true of all these products (material, lettering…).">
                    <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <ChannelsGroup hint="Optional: which of our channels every video is meant for. A product can have its own below.">
                    <ChannelMultiSelect channels={ownChannels} value={channelIds} onChange={setChannelIds} />
                  </ChannelsGroup>
                </div>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title={`Products (${filled.length})`}
              description="A product page link (Etsy, Shopify, most shops — its title and photos are read), or a name with photos. Up to 20."
              actions={
                <>
                  <Button size="sm" variant="ghost" onClick={openLibrary} disabled={rows.length >= 20}>
                    + From the library
                  </Button>
                  <Button size="sm" onClick={() => setRows((l) => (l.length >= 20 ? l : [...l, blank()]))} disabled={rows.length >= 20}>
                    + Add product
                  </Button>
                </>
              }
            />
            <div className="space-y-3">
              {rows.map((r, i) => (
                <div key={r.key} className="rounded-control border border-line p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-medium text-ink-2">Product {i + 1}</span>
                    {rows.length > 1 && (
                      <Button size="sm" variant="ghost" onClick={() => setRows((l) => l.filter((x) => x.key !== r.key))}>
                        Remove
                      </Button>
                    )}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input placeholder="Product link (https://…)" value={r.link} onChange={(e) => update(r.key, { link: e.target.value })} />
                    <Input placeholder="Product name" value={r.productName} onChange={(e) => update(r.key, { productName: e.target.value })} />
                    <Input
                      placeholder="Facts (optional): sizes, material, what is printed…"
                      value={r.facts}
                      onChange={(e) => update(r.key, { facts: e.target.value })}
                      className="sm:col-span-2"
                    />
                    <label className="flex min-w-0 flex-wrap items-center gap-2 text-[13.5px] text-ink-2 sm:col-span-2">
                      <span className={buttonClass('secondary', 'sm')}>
                        {r.photos.length ? 'Change photos' : '+ Add photos'}
                        <input
                          type="file"
                          multiple
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => update(r.key, { photos: Array.from(e.target.files ?? []).slice(0, 10) })}
                          className="hidden"
                        />
                      </span>
                      {r.photos.length ? (
                        <Badge tone="success">
                          {r.photos.length} photo{r.photos.length === 1 ? '' : 's'}
                        </Badge>
                      ) : (
                        <span className="text-ink-3">or use the link’s photos</span>
                      )}
                    </label>
                    {Boolean(ownChannels?.length) && (
                      <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13.5px] text-ink-2 sm:col-span-2">
                        <div className="w-56">
                          <Select
                            controlSize="sm"
                            aria-label={`Channels of product ${i + 1}`}
                            value={r.channels ? 'own' : 'batch'}
                            onChange={(e) => update(r.key, { channels: e.target.value === 'own' ? [...channelIds] : null })}
                          >
                            <option value="batch">Channels: as the batch</option>
                            <option value="own">Channels: its own…</option>
                          </Select>
                        </div>
                        {r.channels && <ChannelMultiSelect channels={ownChannels} value={r.channels} onChange={(ids) => update(r.key, { channels: ids })} label={`Channels of product ${i + 1}`} />}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>
          {library && <LibraryPicker library={library} have={rows.map((r) => r.link.trim())} onAdd={addFromLibrary} onClose={() => setLibrary(null)} />}
        </div>

        <div className="space-y-4">
          <Card className="lg:sticky lg:top-4">
            <CardHeader title="Estimate" />
            {estimate ? (
              <div className="space-y-2 text-[13.5px]">
                {estimate.lines.map((l) => (
                  <div key={l.label} className="flex justify-between gap-3">
                    <span className="min-w-0 text-ink-2">
                      {l.label}
                      <span className="block break-words text-caption text-ink-3">{l.detail}</span>
                    </span>
                    <span className="tabular-nums">{l.credits.toFixed(2)}</span>
                  </div>
                ))}
                <div className="flex justify-between border-t border-line pt-2 font-semibold">
                  <span>Total · {filled.length} videos</span>
                  <span className="tabular-nums">{estimate.total.toFixed(2)}</span>
                </div>
              </div>
            ) : (
              <p className="text-[13.5px] text-ink-3">Choose a template and add products.</p>
            )}
            {problems.length > 0 && (
              <Notice tone="warn" className="mt-3">
                {problems[0]}
              </Notice>
            )}
            {error && (
              <Notice tone="danger" className="mt-3">
                {error}
              </Notice>
            )}
            <Button variant="primary" className="mt-4 w-full" disabled={!estimate || !template || busy || problems.length > 0} onClick={() => void start()}>
              {busy ? 'Starting…' : `Make ${filled.length || ''} video${filled.length === 1 ? '' : 's'}`}
            </Button>
          </Card>

          {batches.length > 0 && (
            <Card>
              <CardHeader title="Earlier batches" />
              <ul className="space-y-2 text-[13.5px]">
                {batches.slice(0, 8).map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2">
                    <Link href={`/create/batch/${b.id}`} className="min-w-0 truncate hover:underline" title={b.name}>
                      {b.name}
                    </Link>
                    <span className="shrink-0 text-caption tabular-nums text-ink-3">
                      {b.created}/{b.products}
                      {b.failed ? ` · ${b.failed} failed` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </PageShell>
  );
}
