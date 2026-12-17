'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Empty, Field, Input, Menu, Modal, Table, Td, Textarea, Th, confirmDialog, toast } from '@/components/ui';
import type { LibraryProduct } from '@/lib/products/store';

const TAG_ICON = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" />
    <circle cx="7.5" cy="7.5" r="1.5" />
  </svg>
);

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const j = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {};
  return { ok: Boolean(res?.ok), error: j.error };
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const host = (link: string) => {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
};

/** /products: the library, with search, add, change and delete (anyone signed in). */
export function ProductsView({ items, q: q0 }: { items: LibraryProduct[]; q: string }) {
  const router = useRouter();
  const [q, setQ] = useState(q0);
  const [editing, setEditing] = useState<LibraryProduct | 'new' | null>(null);
  const f = fold(q.trim());
  const shown = items.filter((p) => !f || [p.productName, p.link, p.facts, ...p.tags].some((x) => fold(x).includes(f)));
  async function remove(p: LibraryProduct) {
    const ok = await confirmDialog({ title: `Delete “${p.productName || host(p.link)}”?`, message: 'Schedules that use it keep its name and link, without its facts and tags.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const r = await send(`/api/products/${p.id}`, 'DELETE');
    if (!r.ok) return toast.error(r.error ?? 'Could not delete it.');
    toast.success('Product deleted.');
    router.refresh();
  }
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13.5px] text-ink-3">
          {items.length ? `${items.length} product${items.length === 1 ? '' : 's'}${f ? ` · ${shown.length} match` : ''}` : 'No products yet'}
        </p>
        {items.length > 0 && <Input controlSize="sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, link, tag…" aria-label="Search products" className="w-64" />}
        <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
          + Add product
        </Button>
      </div>
      {items.length === 0 ? (
        <Empty
          icon={TAG_ICON}
          title="No products yet"
          action={
            <Button variant="primary" onClick={() => setEditing('new')}>
              Add product
            </Button>
          }
        >
          Keep each product once, with tags like a team or a holiday, and pick it in Schedules and Batch instead of pasting its link every time.
        </Empty>
      ) : (
        <div className="rounded-card border border-line bg-surface">
          <Table>
            <thead>
              <tr>
                <Th>Product</Th>
                <Th>Tags</Th>
                <Th>Facts</Th>
                <Th className="w-12" />
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <Td className="max-w-[340px] py-2">
                    <button type="button" className="block max-w-full truncate text-left text-ink hover:underline" onClick={() => setEditing(p)}>
                      {p.productName || 'Name from its page'}
                    </button>
                    <a href={p.link} target="_blank" rel="noreferrer" className="block truncate text-caption text-ink-3 hover:underline" title={p.link}>
                      {host(p.link)}
                    </a>
                  </Td>
                  <Td className="py-2">
                    <div className="flex flex-wrap gap-1">
                      {p.tags.length ? p.tags.map((t) => <Badge key={t}>{t}</Badge>) : <span className="text-ink-3">—</span>}
                    </div>
                  </Td>
                  <Td className="max-w-[320px] py-2">
                    <span className="line-clamp-2 text-caption">{p.facts || <span className="text-ink-3">—</span>}</span>
                  </Td>
                  <Td className="py-2">
                    <Menu
                      label={`More for ${p.productName || host(p.link)}`}
                      items={[
                        { label: 'Edit…', onSelect: () => setEditing(p) },
                        { label: 'Open its page', onSelect: () => window.open(p.link, '_blank', 'noopener') },
                        'divider',
                        { label: 'Delete', danger: true, onSelect: () => void remove(p) },
                      ]}
                    />
                  </Td>
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <Td colSpan={4} className="text-ink-3">
                    Nothing matches “{q}”.
                  </Td>
                </tr>
              )}
            </tbody>
          </Table>
        </div>
      )}
      {editing && <ProductDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProductDialog({ item, onClose }: { item: LibraryProduct | null; onClose: () => void }) {
  const router = useRouter();
  const [productName, setName] = useState(item?.productName ?? '');
  const [link, setLink] = useState(item?.link ?? '');
  const [facts, setFacts] = useState(item?.facts ?? '');
  const [tags, setTags] = useState((item?.tags ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const body = { productName, link, facts, tags };
    const r = item ? await send(`/api/products/${item.id}`, 'PATCH', body) : await send('/api/products', 'POST', body);
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not save.');
    toast.success(item ? 'Product saved.' : 'Product added.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title={item ? 'Edit product' : 'Add product'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !link.trim()}>
            {busy ? 'Saving…' : item ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Link to its page" hint="Etsy, Shopify, any shop page: its photos and facts are read from it.">
          <Input controlSize="sm" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" />
        </Field>
        <Field label="Name" hint="Empty: the page's title.">
          <Input controlSize="sm" value={productName} onChange={(e) => setName(e.target.value)} placeholder="Dodgers Día de los Muertos jersey" />
        </Field>
        <Field label="Tags" hint="Split by commas. A clone schedule picks this product for a competitor's video whose title has one of them (case and accents ignored).">
          <Input controlSize="sm" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Dodgers, Día de los Muertos" />
        </Field>
        <Field label="Facts (optional)" hint="What the writer should know: sizes, material, what is printed…">
          <Textarea rows={3} value={facts} onChange={(e) => setFacts(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
