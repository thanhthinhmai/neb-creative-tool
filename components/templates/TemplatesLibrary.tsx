'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { CreatorStyle, withStyleBlock } from './CreatorStyle';
import {
  Badge,
  Button,
  Empty,
  Field,
  Input,
  KindTag,
  Menu,
  Modal,
  Notice,
  PageHeader,
  PageShell,
  PageTabs,
  Segmented,
  Select,
  Skeleton,
  Textarea,
  confirmDialog,
  toast,
} from '@/components/ui';
import { LibraryCard } from '../videos/LibraryCard';

/**
 * Every template in one place: video templates (a finished video's shots,
 * timing and words) and image templates (a reference ad, with or without a
 * proven design). "Use" opens the creator that makes it — Video Ads, or
 * Static Ads → Clone — with the template already chosen. Searched, sorted
 * (newest / most used / name) and filtered by the products each was made for.
 */

interface VideoTemplate {
  id: string;
  name: string;
  description: string | null;
  productKind: string | null;
  durationS: number;
  aspectRatio: string;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  shots: number;
  createdAt: string;
  adKind: string;
  audioSource: string;
  hasVoice: boolean;
  qcNotes: string | null;
  /** How its videos did once posted on our channels; null until one is linked to a post. */
  results: { posts: number; medianViews: number | null; medianScore: number | null; outliers: number; verdict: 'works' | 'weak' | null } | null;
  uses: number;
  exampleProduct: string;
  sourceRunId: string | null;
  sourceRunName: string | null;
  createdByName: string | null;
  canChange: boolean;
}
interface ImageTemplate {
  id: string;
  name: string;
  imageUrl: string;
  link: string | null;
  note: string | null;
  productKind: string | null;
  spec: unknown;
  uses: number;
  createdAt: string;
}

type Tab = 'video' | 'image';
type Sort = 'newest' | 'uses' | 'name';

async function getJson<T>(url: string, key: string): Promise<T[] | string> {
  const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
  if (!res) return 'The app could not be reached.';
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) return (j as { error?: string } | null)?.error ?? `Could not load (${res.status}).`;
  return (j as Record<string, T[]>)[key] ?? [];
}

/** "Works · ×2.1 · 5 posts, 1 outlier": how the template's videos did on our channels (Channels › Report). */
function TemplateResultsLine({ r }: { r: NonNullable<VideoTemplate['results']> }) {
  const x = r.medianScore == null ? null : `×${r.medianScore >= 10 ? Math.round(r.medianScore) : r.medianScore.toFixed(1)}`;
  const text = `${r.posts} post${r.posts === 1 ? '' : 's'}${x ? ` · ${x}` : ''}${r.outliers ? ` · ${r.outliers} outlier${r.outliers === 1 ? '' : 's'}` : ''}`;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-3" title="How the videos made from this template did once posted on our channels. ×N: the median of each post's views against its own channel's usual video (×1 = as usual). Works from ×1.5, Weak under ×0.6, after 3 posts.">
      {r.verdict === 'works' && <Badge tone="success">Works</Badge>}
      {r.verdict === 'weak' && <Badge tone="danger">Weak</Badge>}
      <span className="truncate">{text}</span>
    </p>
  );
}

function sortAndFilter<T extends { name: string; uses: number; createdAt: string; productKind: string | null }>(
  list: T[],
  q: string,
  kind: string,
  sort: Sort,
): T[] {
  const term = q.trim().toLowerCase();
  return list
    .filter((t) => (kind === 'all' ? true : kind === 'none' ? !t.productKind : (t.productKind ?? '').toLowerCase() === kind))
    .filter((t) => !term || `${t.name} ${t.productKind ?? ''}`.toLowerCase().includes(term))
    .sort((a, b) => (sort === 'uses' ? b.uses - a.uses : sort === 'name' ? a.name.localeCompare(b.name) : b.createdAt.localeCompare(a.createdAt)));
}

/** The product kinds used, most common first (filter chips). */
function kindsOf(list: { productKind: string | null }[]): { id: string; label: string; count: number }[] {
  const m = new Map<string, number>();
  let none = 0;
  for (const t of list) {
    const k = t.productKind?.trim().toLowerCase();
    if (k) m.set(k, (m.get(k) ?? 0) + 1);
    else none++;
  }
  const chips = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, label: id, count }));
  if (none) chips.push({ id: 'none', label: 'not set', count: none });
  return chips;
}

export function TemplatesLibrary({ initialTab, focus }: { initialTab?: Tab; focus?: string | null }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'video');
  const [videos, setVideos] = useState<VideoTemplate[] | string | null>(null);
  const [images, setImages] = useState<ImageTemplate[] | string | null>(null);
  const [playing, setPlaying] = useState<VideoTemplate | null>(null);
  const [editing, setEditing] = useState<{ kind: Tab; id: string } | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('all');
  const [sort, setSort] = useState<Sort>('newest');
  const focused = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void getJson<VideoTemplate>('/api/social/templates', 'templates').then(setVideos);
    void getJson<ImageTemplate>('/api/static/references', 'references').then(setImages);
  }, []);

  // Opened from "Template saved — open": scroll to it.
  useEffect(() => {
    if (focus && Array.isArray(videos)) setTimeout(() => focused.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
  }, [focus, videos]);

  function pickTab(t: Tab) {
    setTab(t);
    setKind('all');
    window.history.replaceState(null, '', `/templates?tab=${t}`);
  }

  async function removeVideo(t: VideoTemplate) {
    if (!(await confirmDialog({ title: `Delete the template "${t.name}"?`, message: 'Videos made from it are kept.', confirmLabel: 'Delete', danger: true })))
      return;
    const res = await fetch(`/api/social/templates/${t.id}`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not delete.');
    setVideos((l) => (Array.isArray(l) ? l.filter((x) => x.id !== t.id) : l));
    toast.success('Template deleted.');
  }
  async function removeImage(t: ImageTemplate) {
    if (!(await confirmDialog({ title: `Delete "${t.name}" from the library?`, message: 'Ads made from it are kept.', confirmLabel: 'Delete', danger: true })))
      return;
    const res = await fetch(`/api/static/references?id=${t.id}`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not delete.');
    setImages((l) => (Array.isArray(l) ? l.filter((x) => x.id !== t.id) : l));
    toast.success('Deleted.');
  }

  const list = tab === 'video' ? videos : images;
  const chips = useMemo(() => (Array.isArray(list) ? kindsOf(list) : []), [list]);
  const shownVideos = Array.isArray(videos) ? sortAndFilter(videos, q, kind, sort) : [];
  const shownImages = Array.isArray(images) ? sortAndFilter(images, q, kind, sort) : [];

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Library"
        title="Templates"
        description="Proven ads kept to make again for another product — the same shots and timing for a video, the same layout and look for an image."
      />
      <PageTabs
        className="mb-4"
        value={tab}
        onChange={pickTab}
        tabs={[
          { id: 'video', label: 'Video', count: Array.isArray(videos) ? videos.length : undefined },
          { id: 'image', label: 'Image', count: Array.isArray(images) ? images.length : undefined },
        ]}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search templates"
          aria-label="Search templates"
          className="max-w-[300px]"
          controlSize="sm"
        />
        <div className="w-40">
          <Select controlSize="sm" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
            <option value="newest">Newest first</option>
            <option value="uses">Most used</option>
            <option value="name">Name A–Z</option>
          </Select>
        </div>
        <p className="min-w-0 text-[13px] text-ink-3 sm:ml-auto">
          {tab === 'video' ? (
            <>
              Add one: on{' '}
              <Link href="/videos" className="text-accent underline">
                Videos
              </Link>
              , a finished video → ⋯ → <b>☆ Save as template</b>.
            </>
          ) : (
            <>
              Add one: a Static Ads editor → ⋯ → <b>Save to library</b>.
            </>
          )}
        </p>
      </div>
      {chips.length > 1 && (
        <Segmented
          size="sm"
          className="mb-5"
          value={kind}
          onChange={setKind}
          options={[{ id: 'all', label: 'All products' }, ...chips.map((c) => ({ id: c.id, label: c.label, count: c.count }))]}
        />
      )}

      {typeof list === 'string' && <Notice tone="danger">Templates could not be loaded: {list}</Notice>}
      {list === null && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="aspect-[4/5] rounded-card" />
          ))}
        </div>
      )}

      {tab === 'video' &&
        Array.isArray(videos) &&
        (!shownVideos.length ? (
          <Empty title={videos.length ? 'No template matches' : 'No video templates yet'}>
            {videos.length ? 'Try another word or product.' : 'Save a finished video as a template from Videos, then make it again for any product.'}
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
            {shownVideos.map((t) => (
              <div key={t.id} ref={t.id === focus ? focused : undefined}>
                <LibraryCard
                  selected={t.id === focus}
                  media={
                    <button
                      onClick={() => t.previewUrl && setPlaying(t)}
                      disabled={!t.previewUrl}
                      title={t.previewUrl ? 'Play the video as it was saved' : 'No preview yet'}
                      className="group/p relative block h-full w-full"
                    >
                      {t.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={t.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className="block h-full w-full" />
                      )}
                      {t.previewUrl && (
                        <span className="absolute inset-0 grid place-items-center text-[30px] text-white opacity-80 drop-shadow transition group-hover/p:opacity-100">
                          ▶
                        </span>
                      )}
                    </button>
                  }
                >
                  <p className="line-clamp-2 text-[14.5px] font-medium leading-snug text-ink" title={t.name}>
                    {t.name}
                  </p>
                  <div className="flex min-w-0 items-center gap-2">
                    <KindTag className="shrink-0">{t.adKind}</KindTag>
                    <span className="min-w-0 truncate text-[13px] tabular-nums text-ink-3" title={`${t.aspectRatio} · ${t.shots} shots · ${t.durationS.toFixed(0)}s`}>
                      {t.hasVoice ? 'Voice' : t.audioSource === 'music' ? 'Music' : t.audioSource === 'none' ? 'Silent' : 'Sound'} · {t.aspectRatio} · {t.shots} shots · {t.durationS.toFixed(0)}s
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[13px] text-ink-3" title={t.exampleProduct}>
                    For: {t.productKind || <span className="text-warn">product kind not set</span>}
                  </p>
                  <p className="truncate text-[13px] text-ink-3" title={t.createdByName ? `by ${t.createdByName}` : undefined}>
                    Used {t.uses}×{t.qcNotes ? ' · has QC notes' : ''}
                    {t.createdByName ? ` · by ${t.createdByName}` : ''}
                  </p>
                  {t.results && <TemplateResultsLine r={t.results} />}
                  {t.sourceRunId && (
                    <Link href={`/runs/${t.sourceRunId}`} className="truncate text-[13px] text-accent hover:underline" title={t.sourceRunName ?? ''}>
                      From: {t.sourceRunName}
                    </Link>
                  )}
                  <div className="mt-auto flex items-center gap-1.5 pt-2">
                    <Button size="sm" variant="primary" href={`/create?template=${t.id}`} className="flex-1">
                      Use
                    </Button>
                    <Menu
                      items={[
                        { label: 'Edit', onSelect: () => setEditing({ kind: 'video', id: t.id }), disabled: !t.canChange },
                        t.previewUrl ? { label: 'Play preview', onSelect: () => setPlaying(t) } : null,
                        'divider',
                        { label: 'Delete', danger: true, onSelect: () => void removeVideo(t), disabled: !t.canChange },
                      ]}
                    />
                  </div>
                </LibraryCard>
              </div>
            ))}
          </div>
        ))}

      {tab === 'image' &&
        Array.isArray(images) &&
        (!shownImages.length ? (
          <Empty title={images.length ? 'No template matches' : 'No image templates yet'}>
            {images.length ? 'Try another word or product.' : 'Keep a proven image ad in the library from the Static Ads editor.'}
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
            {shownImages.map((t) => (
              <LibraryCard
                key={t.id}
                media={
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={t.imageUrl} alt="" className="h-full w-full object-cover" />
                }
              >
                <p className="line-clamp-2 text-[14.5px] font-medium leading-snug text-ink" title={t.name}>
                  {t.name}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={t.spec ? 'accent' : 'neutral'}>{t.spec ? '★ Design kept' : 'Reference only'}</Badge>
                  {t.link && (
                    <a href={t.link} target="_blank" rel="noreferrer" className="text-[13px] text-accent hover:underline">
                      Ad ↗
                    </a>
                  )}
                </div>
                <p className="line-clamp-2 text-[13px] text-ink-3">For: {t.productKind || <span className="text-warn">product kind not set</span>}</p>
                {t.note && (
                  <p className="line-clamp-2 text-[13px] text-ink-3" title={t.note}>
                    {t.note}
                  </p>
                )}
                <p className="text-[13px] text-ink-3">Used {t.uses}×</p>
                <div className="mt-auto flex items-center gap-1.5 pt-2">
                  <Button size="sm" variant="primary" href={`/static?clone=${t.id}`} className="flex-1">
                    Use
                  </Button>
                  <Menu
                    items={[
                      { label: 'Edit', onSelect: () => setEditing({ kind: 'image', id: t.id }) },
                      'divider',
                      { label: 'Delete', danger: true, onSelect: () => void removeImage(t) },
                    ]}
                  />
                </div>
              </LibraryCard>
            ))}
          </div>
        ))}

      <Modal open={Boolean(playing?.previewUrl)} onClose={() => setPlaying(null)} title={playing?.name} width={720}>
        {playing?.previewUrl && <video src={playing.previewUrl} controls autoPlay className="max-h-[70vh] w-full rounded-lg bg-black" />}
      </Modal>
      {editing && (
        <EditTemplate
          kind={editing.kind}
          item={
            editing.kind === 'video'
              ? (videos as VideoTemplate[]).find((v) => v.id === editing.id)!
              : (images as ImageTemplate[]).find((v) => v.id === editing.id)!
          }
          onClose={() => setEditing(null)}
          onSaved={(patch) => {
            if (editing.kind === 'video') setVideos((l) => (Array.isArray(l) ? l.map((x) => (x.id === editing.id ? { ...x, ...patch } : x)) : l));
            else setImages((l) => (Array.isArray(l) ? l.map((x) => (x.id === editing.id ? { ...x, ...patch } : x)) : l));
            setEditing(null);
            toast.success('Saved.');
          }}
        />
      )}
    </PageShell>
  );
}

/** Name, what it is for (warned about when used for something very different), and notes. */
function EditTemplate(props: { kind: Tab; item: VideoTemplate | ImageTemplate; onClose: () => void; onSaved: (patch: Record<string, string>) => void }) {
  const v = props.item as VideoTemplate;
  const i = props.item as ImageTemplate;
  const [name, setName] = useState(props.item.name);
  const [productKind, setProductKind] = useState(props.item.productKind ?? '');
  const [about, setAbout] = useState((props.kind === 'video' ? v.description : i.note) ?? '');
  const [qcNotes, setQcNotes] = useState(props.kind === 'video' ? (v.qcNotes ?? '') : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    // The server keeps the old name when it is cleared: say so instead of showing an empty one.
    if (!name.trim()) return setError('The name cannot be empty.');
    setBusy(true);
    setError(null);
    const res =
      props.kind === 'video'
        ? await fetch(`/api/social/templates/${props.item.id}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: name.trim(), productKind, description: about, qcNotes }),
          }).catch(() => null)
        : await fetch('/api/static/references', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: props.item.id, name: name.trim(), productKind, note: about }),
          }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not save.');
    else
      props.onSaved(props.kind === 'video' ? { name: name.trim(), productKind, description: about, qcNotes } : { name: name.trim(), productKind, note: about });
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title="Edit template"
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name">
          <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="What products it is for" hint="Used to warn when it is used for something very different.">
          <Input value={productKind} onChange={(e) => setProductKind(e.target.value)} placeholder='e.g. "baseball jersey on a hanger", "book nook kit"' />
        </Field>
        <Field label={props.kind === 'video' ? 'Description' : 'Note'}>
          <Textarea rows={2} value={about} onChange={(e) => setAbout(e.target.value)} />
        </Field>
        {props.kind === 'video' && (
          <Field label="QC notes" hint="What every video from it must get right — the frame and clip checks read them.">
            <Textarea rows={4} value={qcNotes} onChange={(e) => setQcNotes(e.target.value)} />
          </Field>
        )}
        {props.kind === 'video' && <CreatorStyle onNotes={(block) => setQcNotes((n) => withStyleBlock(n, block))} />}
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  );
}
