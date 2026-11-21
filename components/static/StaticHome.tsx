'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  CardHeader,
  Checkbox,
  confirmDialog,
  Empty,
  Field,
  IconButton,
  Input,
  List,
  ListRow,
  MediaCard,
  Menu,
  Modal,
  Notice,
  PageHeader,
  PageShell,
  Segmented,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@/components/ui';
import { SIZES as ALL_SIZES } from '@/lib/static/compose';
import { headlinesFrom, looksLikeHeadlines } from '@/lib/static/headlines';
import { useDocPrefill } from '@/components/flo/useDocPrefill';
import { Preview, type PreviewItem } from './Preview';
import { LanguageSelect, SizePicker } from './SizePicker';
import { QcBadge, ResultsLine, ReviewBadge, ShareButton, ZipLink, type StaticQc, type StaticResults, type StaticReview } from './shared';

/** A download of one exported file, named after the ad and its size (accents kept). */
export const downloadUrl = (url: string, name: string, size: string) =>
  `/api/static/file?u=${encodeURIComponent(url)}&name=${encodeURIComponent(`${name} ${size.replace(/[:.]/g, 'x').replace('customx', '')}`)}`;

/** The exported sizes to preview (every size the ad has, custom ones too); an ad not exported yet shows its picture. */
function previewItems(a: { name: string; imageUrl: string; exports: Record<string, string> }): PreviewItem[] {
  const done = Object.entries(a.exports).map(([id, src]) => {
    const def = ALL_SIZES.find((x) => x.id === id);
    const m = /^custom:(\d+)x(\d+)$/.exec(id);
    const w = def?.w ?? Number(m?.[1] ?? 1080);
    const h = def?.h ?? Number(m?.[2] ?? 1080);
    return { id, label: def ? (id.includes('x') ? def.label : id) : `${w}×${h}`, w, h, src, download: downloadUrl(src, a.name, id) };
  });
  return done.length ? done : [{ id: 'picture', label: 'Picture', w: 1080, h: 1350, src: a.imageUrl }];
}

/** How many ads the list shows at first, and how many more each "Load more" adds. */
const PAGE = 48;

/**
 * Static Ads: the image ads made so far; new ones cloned from reference ads
 * (one, or a batch: references × products) — rebuilt from the products' own
 * photos, lib/static/clone.ts — or started from an uploaded picture. Meta
 * results can be imported to see which ads win; ads can be shared for review.
 */

interface Ad {
  id: string;
  kind?: string;
  status?: string;
  error?: string | null;
  name: string;
  imageUrl: string;
  exports: Record<string, string>;
  updatedAt: string;
  createdAt?: string;
  qc?: StaticQc | null;
  results?: StaticResults | null;
  review?: StaticReview | null;
  product?: { title: string } | null;
}
interface LibraryRef {
  id: string;
  name: string;
  imageUrl: string;
  link: string | null;
  spec: unknown;
  uses: number;
}

type Sort = 'new' | 'ctr' | 'cpr';

export function StaticHome() {
  const router = useRouter();
  const [ads, setAds] = useState<Ad[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const csvRef = useRef<HTMLInputElement>(null);
  // Opened from the Template page (Use on an image template): the clone form, that template chosen.
  const search = useSearchParams();
  const cloneFrom = search.get('clone');
  // Opened from the AI Copywriter (?headlines= / ?doc=): straight to the form, ideas filled in.
  const [cloning, setCloning] = useState(Boolean(cloneFrom || search.get('headlines') || search.get('doc')));
  const [previewing, setPreviewing] = useState<Ad | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [kitOpen, setKitOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const [sort, setSort] = useState<Sort>('new');
  const [imported, setImported] = useState<{ matched: number; matchedNames: string[]; unmatched: (StaticResults & { adName: string })[] } | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');

  // Typing in the search box waits a moment before asking the server.
  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const p = new URLSearchParams({ limit: String(limit) });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    void fetch(`/api/static?${p}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        setAds(j.ads ?? []);
        setTotal(j.total ?? (j.ads ?? []).length);
      });
  }, [tick, limit, q, status]);

  // Ads being made (a clone, a batch, variants) and checks still running: the list refreshes until they are done.
  // A check that could not run (verdict "error") is not waited on: the card offers "Check again".
  const pending = (ads ?? []).some(
    (a) => a.status === 'working' || a.status === 'queued' || (Object.keys(a.exports).length > 0 && a.kind === 'composite' && !a.qc && a.status === 'ready'),
  );
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setTick((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [pending, ads]);

  // The best CTR among ads of the same product with results: the one to learn from.
  const best = useMemo(() => {
    const top = new Map<string, Ad>();
    for (const a of ads ?? []) {
      if (a.results?.ctr == null) continue;
      const key = a.product?.title || a.name;
      const cur = top.get(key);
      if (!cur || (a.results.ctr ?? 0) > (cur.results?.ctr ?? 0)) top.set(key, a);
    }
    const counts = new Map<string, number>();
    for (const a of ads ?? []) if (a.results?.ctr != null) counts.set(a.product?.title || a.name, (counts.get(a.product?.title || a.name) ?? 0) + 1);
    return new Set([...top.entries()].filter(([k]) => (counts.get(k) ?? 0) > 1).map(([, a]) => a.id));
  }, [ads]);

  const shown = useMemo(() => {
    const list = [...(ads ?? [])];
    if (sort === 'ctr') list.sort((a, b) => (b.results?.ctr ?? -1) - (a.results?.ctr ?? -1));
    if (sort === 'cpr') list.sort((a, b) => (a.results?.costPerResult ?? Infinity) - (b.results?.costPerResult ?? Infinity));
    return list;
  }, [ads, sort]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('image', file);
    const res = await fetch('/api/static', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(false);
      setError(j.error ?? 'Could not upload.');
      return;
    }
    router.push(`/static/${j.ad.id}`);
  }

  /** An Ads Manager export onto the ads: matched by name; the rest offered to match by hand. */
  async function importResults(file: File | undefined) {
    if (!file) return;
    setError(null);
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/static/results', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setError(j.error ?? 'Could not read that file.');
      return;
    }
    setImported(j);
    setTick((n) => n + 1);
  }

  async function assign(row: StaticResults & { adName: string }, adId: string) {
    if (!adId) return;
    await fetch('/api/static/results', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assign: [{ adId, rows: [row] }] }),
    }).catch(() => null);
    setImported((cur) => (cur ? { ...cur, matched: cur.matched + 1, unmatched: cur.unmatched.filter((r) => r !== row) } : cur));
    setTick((n) => n + 1);
  }

  /** Delete every ticked ad (and its exported files); one still being made is refused and listed. */
  async function removeSelected() {
    const list = (ads ?? []).filter((a) => selected.has(a.id));
    if (!list.length) return;
    if (!(await confirmDialog({ title: `Delete ${list.length} image ad${list.length > 1 ? 's' : ''}?`, message: 'Their files and earlier versions are deleted too.', confirmLabel: 'Delete', danger: true }))) return;
    setBusy(true);
    const failed: string[] = [];
    for (const a of list) {
      const res = await fetch(`/api/static/${a.id}`, { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) failed.push(`${a.name}: ${(res ? await res.json().catch(() => ({})) : {}).error ?? 'could not delete'}`);
    }
    setBusy(false);
    setSelected(new Set());
    setError(failed.length ? `Not deleted — ${failed.join('; ')}` : null);
    setTick((n) => n + 1);
  }

  async function remove(ad: Ad) {
    if (!(await confirmDialog({ title: `Delete "${ad.name}"?`, message: 'Its files and earlier versions are deleted too.', confirmLabel: 'Delete', danger: true }))) return;
    const res = await fetch(`/api/static/${ad.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) {
      setAds((list) => (list ?? []).filter((a) => a.id !== ad.id));
      setTotal((n) => Math.max(0, n - 1));
    } else toast.error(((res ? await res.json().catch(() => ({})) : {}) as { error?: string }).error ?? 'Could not delete.');
  }

  /** The QC check again (after it could not run, or after fixing something by hand). */
  async function checkAgain(ad: Ad) {
    const res = await fetch(`/api/static/${ad.id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'check' }) }).catch(() => null);
    if (!res?.ok) toast.error(((res ? await res.json().catch(() => ({})) : {}) as { error?: string }).error ?? 'The check could not run.');
    setTick((n) => n + 1);
  }

  const hasResults = (ads ?? []).some((a) => a.results);
  const toggleSelect = (id: string, on: boolean) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  async function retry(ad: Ad) {
    await fetch(`/api/static/${ad.id}/do`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'retry' }),
    }).catch(() => null);
    setTick((n) => n + 1);
  }
  const statusOf = (a: Ad) =>
    a.status === 'queued' ? (
      <Badge tone="accent">Queued</Badge>
    ) : a.status === 'working' ? (
      <Badge tone="accent" pulse>
        Being made
      </Badge>
    ) : a.status === 'failed' ? (
      <Badge tone="danger" title={a.error ?? ''}>
        Failed
      </Badge>
    ) : Object.keys(a.exports).length ? (
      <span className="text-caption font-normal tabular-nums text-ink-3">
        {Object.keys(a.exports).length} size{Object.keys(a.exports).length === 1 ? '' : 's'} exported
      </span>
    ) : (
      <span className="text-caption font-normal text-ink-3">Not exported yet</span>
    );

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Create"
        title="Static Ads"
        description="Clone a proven ad for your products, or upload a picture and set the words on it."
        actions={
          <>
            <Menu
              label="More actions"
              items={[
                { label: 'Brand kit', onSelect: () => setKitOpen(true) },
                { label: 'Import results (Ads Manager CSV)', onSelect: () => csvRef.current?.click() },
              ]}
            />
            <Button disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? 'Uploading…' : 'Upload a picture'}
            </Button>
            <Button variant="accent" onClick={() => setCloning((c) => !c)} aria-expanded={cloning}>
              Clone an ad
            </Button>
          </>
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          void upload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={csvRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => {
          void importResults(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {error && (
        <Notice tone="danger" className="mb-5">
          {error}
        </Notice>
      )}
      {cloning && (
        <CloneForm
          initialPick={cloneFrom}
          onClose={() => setCloning(false)}
          onBatch={() => {
            setCloning(false);
            setTick((n) => n + 1);
          }}
        />
      )}
      <KitModal open={kitOpen} onClose={() => setKitOpen(false)} />
      {imported && (
        <Card className="mb-6">
          <CardHeader
            title={`Results imported: ${imported.matched} ad${imported.matched === 1 ? '' : 's'} matched`}
            description={imported.unmatched.length ? `${imported.unmatched.length} row${imported.unmatched.length === 1 ? '' : 's'} to match by hand — pick the ad each one belongs to.` : undefined}
            actions={
              <Button size="sm" variant="ghost" onClick={() => setImported(null)}>
                Close
              </Button>
            }
          />
          {imported.unmatched.length > 0 && (
            <List bordered>
              {imported.unmatched.map((r, i) => (
                <ListRow
                  key={i}
                  title={<span title={r.adName}>{r.adName}</span>}
                  meta={
                    <span className="tabular-nums">
                      CTR {r.ctr ?? '—'}% · spent {r.spend ?? '—'}
                    </span>
                  }
                  actions={
                    <Select controlSize="sm" defaultValue="" onChange={(e) => void assign(r, e.target.value)} aria-label={`Which ad is ${r.adName}?`} className="w-[220px] max-w-[45vw]">
                      <option value="">Which ad is it?</option>
                      {(ads ?? []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </Select>
                  }
                />
              ))}
            </List>
          )}
        </Card>
      )}

      {ads && (ads.length > 0 || q || status) && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ads or products…" aria-label="Search ads" className="w-full sm:w-[260px]" />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="w-full sm:w-[180px]">
            <option value="">All statuses</option>
            <option value="ready">Ready</option>
            <option value="working">Being made</option>
            <option value="queued">Queued</option>
            <option value="failed">Failed</option>
            <option value="review">Reviewed</option>
          </Select>
          <Segmented
            options={[
              { id: 'new', label: 'Newest' },
              { id: 'ctr', label: 'Best CTR' },
              { id: 'cpr', label: 'Lowest cost' },
            ]}
            value={sort}
            onChange={(v) => setSort(v as Sort)}
          />
          <span className="ml-auto text-secondary tabular-nums text-ink-3">
            {total} ad{total === 1 ? '' : 's'}
          </span>
        </div>
      )}
      {sort !== 'new' && ads && ads.length > 0 && !hasResults && (
        <Notice tone="info" className="mb-4">
          No results yet — import an Ads Manager CSV (⋯ → Import results) to sort by CTR or cost.
        </Notice>
      )}
      {selected.size > 0 && (
        <div className="sticky top-14 z-20 mb-4 flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface/95 px-4 py-2.5 shadow-pop backdrop-blur md:top-2">
          <span className="text-secondary font-medium tabular-nums text-ink">{selected.size} selected</span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set((ads ?? []).map((a) => a.id)))}>
            Select all
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ZipLink ids={[...selected]} label="ZIP (PNG)" />
            <ZipLink ids={[...selected]} label="ZIP (JPG)" format="jpg" />
            <ShareButton ids={[...selected]} label="Share for review" />
            <Button size="sm" variant="danger" onClick={() => void removeSelected()} disabled={busy}>
              {busy ? 'Deleting…' : `Delete ${selected.size}`}
            </Button>
          </div>
        </div>
      )}

      {ads === null ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="aspect-[4/5] w-full rounded-card" />
          ))}
        </div>
      ) : !ads.length ? (
        <Empty
          title={q || status ? 'No ad matches' : 'No image ads yet'}
          action={
            q || status ? undefined : (
              <Button variant="accent" onClick={() => setCloning(true)}>
                Clone an ad
              </Button>
            )
          }
        >
          {q || status ? 'Try another search or status.' : 'Clone a proven ad onto your product, or upload a picture to put words on.'}
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {shown.map((a) => {
            const thumb = a.exports['4:5'] ?? a.exports['1:1'] ?? Object.values(a.exports)[0] ?? a.imageUrl;
            return (
              <MediaCard
                key={a.id}
                selected={selected.has(a.id)}
                media={
                  <button type="button" onClick={() => setPreviewing(a)} title={`Preview “${a.name}”`} className="group/m absolute inset-0 block w-full">
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumb} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="grid h-full w-full place-items-center text-secondary text-ink-3">
                        {a.status === 'queued' ? 'Queued' : a.status === 'failed' ? 'Not made' : 'Being made…'}
                      </span>
                    )}
                    <span className="absolute inset-0 grid place-items-center bg-black/0 text-[14px] font-medium text-white opacity-0 transition group-hover/m:bg-black/35 group-hover/m:opacity-100 group-focus-visible/m:bg-black/35 group-focus-visible/m:opacity-100">
                      Preview
                    </span>
                  </button>
                }
                overlay={
                  <label
                    className={`grid size-7 place-items-center rounded-control bg-surface/95 shadow-card transition ${selected.has(a.id) || selected.size ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100'}`}
                    title="Select (ZIP, share, delete)"
                  >
                    <Checkbox checked={selected.has(a.id)} onChange={(e) => toggleSelect(a.id, e.target.checked)} aria-label={`Select ${a.name}`} />
                  </label>
                }
              >
                <Link href={`/static/${a.id}`} title={a.name} className="line-clamp-2 break-words text-[14.5px] font-medium leading-snug text-ink hover:underline">
                  {a.name}
                </Link>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {statusOf(a)}
                  {a.qc && <QcBadge qc={a.qc} />}
                  {a.review && <ReviewBadge review={a.review} />}
                </div>
                {a.results && <ResultsLine r={a.results} best={best.has(a.id)} />}
                <div className="mt-auto flex items-center gap-1.5 pt-1.5">
                  {a.status === 'failed' && a.kind === 'composite' ? (
                    <Button size="sm" variant="primary" className="flex-1" onClick={() => void retry(a)} title={a.error ?? ''}>
                      Retry
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" className="flex-1" href={`/static/${a.id}`}>
                      Edit
                    </Button>
                  )}
                  <Menu
                    label={`More for ${a.name}`}
                    items={[
                      { label: 'Preview', onSelect: () => setPreviewing(a) },
                      { label: 'Open editor', href: `/static/${a.id}` },
                      a.qc?.verdict === 'error' && { label: 'Check again', onSelect: () => void checkAgain(a) },
                      'divider',
                      { label: 'Delete', danger: true, onSelect: () => void remove(a) },
                    ]}
                  />
                </div>
              </MediaCard>
            );
          })}
        </div>
      )}
      {ads && ads.length < total && (
        <div className="mt-6 flex justify-center">
          <Button onClick={() => setLimit((n) => n + PAGE)}>Load more ({total - ads.length} more)</Button>
        </div>
      )}
      {previewing && <Preview title={previewing.name} items={previewItems(previewing)} start="4:5" onClose={() => setPreviewing(null)} />}
    </PageShell>
  );
}

/**
 * Clone: one reference and one product, or a batch (several references ×
 * several products, made one after another). A reference can be a link, an
 * uploaded image, or an entry from the library — one saved with a design
 * keeps that design for the new products.
 */
function CloneForm({ onClose, onBatch, initialPick }: { onClose: () => void; onBatch: () => void; initialPick?: string | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const [language, setLanguage] = useState('en');
  const [sizes, setSizes] = useState<string[] | null>(null);
  // From the AI Copywriter: ?headlines=line1%0Aline2, or ?doc=<saved document id> (useDocPrefill, below).
  const [ideas, setIdeas] = useState(() => headlinesFrom(params.get('headlines') ?? '').join('\n'));
  const [ideasFrom, setIdeasFrom] = useState<string | null>(params.get('headlines') ? 'the link' : null);
  const ideaList = ideas
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
  const [mode, setMode] = useState<'one' | 'batch'>('one');
  const [refLink, setRefLink] = useState('');
  const [refFile, setRefFile] = useState<File | null>(null);
  const [library, setLibrary] = useState<LibraryRef[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set(initialPick ? [initialPick] : []));
  const [productLink, setProductLink] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [productName, setProductName] = useState('');
  const [facts, setFacts] = useState('');
  // A saved document: a list of hooks/headlines goes to the headline ideas, anything else to the product facts.
  useDocPrefill((body, title) => {
    const found = headlinesFrom(body);
    if (looksLikeHeadlines(body, found)) {
      setIdeas(found.join('\n'));
      setIdeasFrom(title ? `“${title}”` : 'the document');
    } else setFacts(body);
  });
  const [example, setExample] = useState('');
  const [refLinks, setRefLinks] = useState('');
  const [productLinks, setProductLinks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/static/references', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => setLibrary(j.references ?? []));
  }, []);

  const isLink = (s: string) => /^https?:\/\/\S+$/.test(s.trim());
  const lines = (s: string) =>
    s
      .split(/\s*\n\s*/)
      .map((x) => x.trim())
      .filter(isLink);
  const byUpload = photos.length > 0;
  const libraryOne = mode === 'one' ? [...picked][0] : undefined;
  const ready =
    mode === 'one'
      ? (refFile || isLink(refLink) || libraryOne) && (byUpload ? productName.trim() : isLink(productLink))
      : (lines(refLinks).length + picked.size) * lines(productLinks).length > 0;
  const count = (lines(refLinks).length + picked.size) * lines(productLinks).length;
  // Why "Clone it" is greyed out (one ad).
  const missing =
    mode === 'one' && !ready
      ? !(refFile || isLink(refLink) || libraryOne)
        ? 'Add the reference ad: a link or the image.'
        : byUpload
          ? 'Type the product name.'
          : 'Add the product page link or its photos.'
      : null;

  function pick(id: string) {
    setPicked((cur) => {
      if (mode === 'one') return cur.has(id) ? new Set() : new Set([id]);
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function forget(id: string) {
    if (!(await confirmDialog({ title: 'Remove this reference?', message: 'It leaves the reference library. Ads already made from it stay.', confirmLabel: 'Remove', danger: true }))) return;
    await fetch(`/api/static/references?id=${id}`, { method: 'DELETE' }).catch(() => null);
    setLibrary((l) => l.filter((r) => r.id !== id));
    setPicked((p) => {
      const n = new Set(p);
      n.delete(id);
      return n;
    });
  }

  async function submit() {
    setBusy(true);
    setError(null);
    if (mode === 'batch') {
      const res = await fetch('/api/static/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ references: lines(refLinks), libraryIds: [...picked], products: lines(productLinks), example, language, sizes, headlines: ideaList }),
      }).catch(() => null);
      const j = res ? await res.json().catch(() => ({})) : {};
      setBusy(false);
      if (!res?.ok) setError(j.error ?? 'Could not start the batch.');
      else onBatch();
      return;
    }
    const form = new FormData();
    if (libraryOne) form.append('referenceId', libraryOne);
    else if (refFile) form.append('reference', refFile);
    else form.append('referenceLink', refLink.trim());
    if (byUpload) {
      for (const p of photos) form.append('photos', p);
      form.append('productName', productName.trim());
      form.append('facts', facts);
    } else form.append('productLink', productLink.trim());
    if (example.trim()) form.append('example', example.trim());
    form.append('language', language);
    if (sizes?.length) form.append('sizes', sizes.join(','));
    if (ideaList.length) form.append('headlines', ideaList.join('\n'));
    const res = await fetch('/api/static/clone', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(false);
      setError(j.error ?? 'Could not start.');
      return;
    }
    router.push(`/static/${j.id}`);
  }

  return (
    <Card className="mb-6">
      <CardHeader
        title="Clone an ad"
        description="The reference’s concept — layout, type, colours, the job of each line — rebuilt from your product’s own photos and true facts."
        actions={
          <>
            <Segmented
              size="sm"
              options={[
                { id: 'one', label: 'One ad' },
                { id: 'batch', label: 'Batch' },
              ]}
              value={mode}
              onChange={(m) => {
                setMode(m as 'one' | 'batch');
                setPicked(new Set());
              }}
            />
            <IconButton label="Close" size="sm" onClick={onClose}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </IconButton>
          </>
        }
      />
      {error && (
        <Notice tone="danger" className="mb-4">
          {error}
        </Notice>
      )}
      <div className="grid gap-6 md:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <p className="text-subsection text-ink">1. Reference ad{mode === 'batch' ? 's' : ''}</p>
          {mode === 'one' ? (
            <div>
              <Input value={refLink} disabled={Boolean(refFile) || Boolean(libraryOne)} onChange={(e) => setRefLink(e.target.value)} placeholder="Meta Ad Library link, or a link to the image" aria-label="Reference link" />
              <label className={buttonClass('link', 'sm', 'mt-2 inline-flex max-w-full cursor-pointer text-[13.5px]')}>
                <span className="truncate">{refFile ? `✓ ${refFile.name}` : 'or upload the ad image'}</span>
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => setRefFile(e.target.files?.[0] ?? null)} />
              </label>
            </div>
          ) : (
            <Textarea rows={4} value={refLinks} onChange={(e) => setRefLinks(e.target.value)} placeholder="One Ad Library link per line" aria-label="Reference links" />
          )}
          {library.length > 0 && (
            <div>
              <p className="mb-1.5 text-caption font-normal text-ink-3">
                or from the library{mode === 'batch' ? ' (pick several)' : ''} — ★ keeps its proven design
              </p>
              <div className="flex max-h-[200px] flex-wrap gap-2 overflow-y-auto pr-1">
                {library.map((r) => (
                  <div key={r.id} className={`relative w-[92px] overflow-hidden rounded-control border bg-surface ${picked.has(r.id) ? 'border-ink ring-1 ring-ink' : 'border-line'}`}>
                    <button type="button" onClick={() => pick(r.id)} title={r.name} aria-pressed={picked.has(r.id)} className="block w-full">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={r.imageUrl} alt="" className="h-[92px] w-full object-cover" />
                      <span className="block truncate px-1.5 py-1 text-left text-caption font-normal text-ink-2">
                        {r.spec ? '★ ' : ''}
                        {r.name}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void forget(r.id)}
                      aria-label={`Remove ${r.name} from the library`}
                      title="Remove from the library"
                      className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-black/60 text-[13px] text-white hover:bg-black/80"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="min-w-0 space-y-3">
          <p className="text-subsection text-ink">2. Your product{mode === 'batch' ? 's' : ''}</p>
          {mode === 'one' ? (
            <div className="space-y-2">
              <Input value={productLink} disabled={byUpload} onChange={(e) => setProductLink(e.target.value)} placeholder="Product page link (Shopify, Etsy and most stores)" aria-label="Product link" />
              <label className={buttonClass('link', 'sm', 'inline-flex cursor-pointer text-[13.5px]')}>
                {byUpload ? `✓ ${photos.length} photos` : 'or upload its photos'}
                <input type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => setPhotos(Array.from(e.target.files ?? []).slice(0, 10))} />
              </label>
              {byUpload && (
                <div className="space-y-2">
                  <Input value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="Product name" aria-label="Product name" />
                  <Textarea rows={3} value={facts} onChange={(e) => setFacts(e.target.value)} placeholder="What is true of it (pieces, size, material…) — the words use only these" aria-label="Product facts" />
                </div>
              )}
            </div>
          ) : (
            <Textarea rows={4} value={productLinks} onChange={(e) => setProductLinks(e.target.value)} placeholder="One product page link per line" aria-label="Product links" />
          )}
          <Field label="Personalised product? (optional)" hint="An example to show instead of the photos’ placeholders.">
            <Input value={example} onChange={(e) => setExample(e.target.value)} placeholder='e.g. team "BLADES", name "JORDAN", number 17' />
          </Field>
        </div>
      </div>
      <div className="mt-6 grid gap-6 border-t border-line pt-5 md:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-subsection text-ink">3. Words</p>
            <LanguageSelect value={language} onChange={setLanguage} />
          </div>
          <Field label={`Headline ideas (optional, one per line)${ideasFrom ? ` — from ${ideasFrom}` : ''}`} hint="The design uses the one that fits the reference best.">
            <Textarea rows={3} value={ideas} onChange={(e) => setIdeas(e.target.value)} placeholder="e.g. from the AI Copywriter" />
          </Field>
        </div>
        <div className="min-w-0 space-y-3">
          <p className="text-subsection text-ink">4. Sizes</p>
          <SizePicker value={sizes} onChange={setSizes} />
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
        {mode === 'batch' && (
          <span className="text-secondary text-ink-3">{count ? `${count} ads, made one after another (about a minute each)` : 'references × products'}</span>
        )}
        {missing && <span className="text-secondary text-ink-3">{missing}</span>}
        <Button variant="accent" size="lg" disabled={!ready || busy} onClick={() => void submit()}>
          {busy ? 'Starting…' : mode === 'batch' ? `Clone ${count || ''} ads` : 'Clone it'}
        </Button>
      </div>
    </Card>
  );
}

/** The brand's logo, colours and fonts for static ads (applied where a design ticks "Use the brand kit"). */
function KitModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  type Kit = { logoUrl?: string | null; colors?: Record<string, string>; fonts?: { headline?: { name: string } | null; body?: { name: string } | null } };
  const [kit, setKit] = useState<Kit | null>(null);
  const [brand, setBrand] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    void fetch('/api/brand/kit', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        setKit(j.kit ?? {});
        setBrand(j.brand ?? '');
      });
  }, [open]);
  async function send(form: FormData) {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/brand/kit', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not save.');
    else setKit(j.kit ?? {});
  }
  const file = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const form = new FormData();
    form.append(field, f);
    void send(form);
    e.target.value = '';
  };
  // Saved once the picker is let go of (the native "change"), not on every move while dragging:
  // each save rewrites the whole kit, and a burst of them could lose an edit.
  const colourTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const colour = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setKit((k) => (k ? { ...k, colors: { ...(k.colors ?? {}), [key]: value } } : k));
    clearTimeout(colourTimers.current[key]);
    colourTimers.current[key] = setTimeout(() => {
      const form = new FormData();
      form.append(key, value);
      void send(form);
    }, 500);
  };
  const clear = (what: string) => {
    const form = new FormData();
    form.append('clear', what);
    void send(form);
  };
  const COLOURS: [string, string][] = [
    ['primary', 'Accent (headline colour, buttons)'],
    ['secondary', 'Muted (lines, small text)'],
    ['text', 'Text'],
    ['card', 'Card'],
  ];
  return (
    <Modal open={open} onClose={onClose} title={`Brand kit${brand ? ` · ${brand}` : ''}`} description="Used by any cloned ad that ticks “Use the brand kit”. Saved as you change it." footer={<Button onClick={onClose}>Done</Button>}>
      {error && (
        <Notice tone="danger" className="mb-4">
          {error}
        </Notice>
      )}
      {!kit ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="space-y-5 text-secondary">
          <div>
            <p className="mb-2 text-subsection text-ink">Logo</p>
            <div className="flex flex-wrap items-center gap-3">
              {kit.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={kit.logoUrl} alt="" className="h-10 max-w-[160px] rounded-control border border-line object-contain p-1" />
              ) : (
                <span className="text-ink-3">None</span>
              )}
              <label className={buttonClass('secondary', 'sm', 'cursor-pointer')}>
                {kit.logoUrl ? 'Replace' : 'Upload'} (PNG, SVG)
                <input type="file" accept="image/png,image/svg+xml,image/webp,image/jpeg" className="hidden" onChange={file('logo')} />
              </label>
              {kit.logoUrl && (
                <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => clear('logo')}>
                  Remove
                </Button>
              )}
            </div>
          </div>
          <div>
            <p className="mb-2 text-subsection text-ink">Colours</p>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {COLOURS.map(([key, label]) => (
                <label key={key} className="flex min-w-0 items-center gap-2.5">
                  <input type="color" value={kit.colors?.[key] ?? '#000000'} onChange={colour(key)} aria-label={label} className="h-8 w-10 shrink-0 cursor-pointer rounded-control border border-line-strong" />
                  <span className="min-w-0 text-ink-2">
                    {label}
                    {!kit.colors?.[key] && <span className="text-ink-3"> (unset)</span>}
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-subsection text-ink">Fonts</p>
            <List bordered>
              {(['headlineFont', 'bodyFont'] as const).map((key) => {
                const font = key === 'headlineFont' ? kit.fonts?.headline : kit.fonts?.body;
                return (
                  <ListRow
                    key={key}
                    title={key === 'headlineFont' ? 'Headline' : 'Second'}
                    meta={<span className="block truncate">{font?.name ?? 'the design’s own'}</span>}
                    actions={
                      <>
                        <label className={buttonClass('secondary', 'sm', 'cursor-pointer')} title="WOFF2, TTF or OTF">
                          Upload
                          <input type="file" accept=".woff2,.woff,.ttf,.otf" className="hidden" onChange={file(key)} />
                        </label>
                        {font && (
                          <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => clear(key)}>
                            Remove
                          </Button>
                        )}
                      </>
                    }
                  />
                );
              })}
            </List>
          </div>
          {busy && <p className="text-ink-3">Saving…</p>}
        </div>
      )}
    </Modal>
  );
}
