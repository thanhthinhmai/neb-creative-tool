'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Preview } from './Preview';
import { SIZES, STORY_SAFE, TEMPLATES, canvasOf, composeHtml, shapeOf, sizesFor, templateFor, withSpecDefaults, type BrandKit, type CompositeSpec, type FontKind } from '@/lib/static/compose';
import { Button, buttonClass, Card, Checkbox, confirmDialog, cx, Field, IconButton, Input, Menu, Notice, PageShell, Select, Slider, Spinner, Textarea, toast } from '@/components/ui';
import { LanguageSelect, SizePicker } from './SizePicker';
import { VersionList, type StaticVersion } from './Versions';
import { DownloadLinks, EditableName, FixProposal, QcPanel, ResultsLine, ReviewBadge, ShareButton, type StaticQc, type StaticResults, type StaticReview } from './shared';
import { ModelPicker, useModelOptions } from '../ModelPicker';
import { UndoButtons, useUndo } from './useUndo';

/**
 * A cloned static ad: the reference beside our three sizes, previewed as the
 * same HTML the export renders. Every edit saves on its own; "Render PNGs"
 * makes the files again from the saved design.
 */

export interface CompositeAd {
  id: string;
  name: string;
  status: string;
  error: string | null;
  referenceUrl: string | null;
  referenceLink: string | null;
  product: {
    url?: string;
    title: string;
    facts: string;
    photos: string[];
    scenes?: { url: string; prompt: string; from: number; qc: { ok: boolean; issues: string[] } | null }[];
    example?: string;
  } | null;
  spec: Partial<CompositeSpec> | null;
  exports: Record<string, string>;
  exportedAt: string | null;
  qc?: StaticQc | null;
  previousSpec?: unknown;
  referenceOptions?: string[] | null;
  results?: StaticResults | null;
  review?: StaticReview | null;
  versions?: StaticVersion[];
  language?: string | null;
  sizes?: string[] | null;
}

const FONTS: { id: FontKind; label: string }[] = [
  { id: 'serif', label: 'Serif (Georgia)' },
  { id: 'sans', label: 'Sans (Segoe UI)' },
  { id: 'display', label: 'Heavy (Segoe UI Black)' },
];
const PREVIEW_W = 250;

export function CompositeEditor({ initial }: { initial: CompositeAd }) {
  const [ad, setAd] = useState(initial);
  const [spec, setSpec] = useState<CompositeSpec | null>(initial.spec ? withSpecDefaults(initial.spec) : null);
  const [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slotPick, setSlotPick] = useState<number | null>(null);
  const [previewAt, setPreviewAt] = useState<string | null>(null);
  const [kit, setKit] = useState<BrandKit | null>(null);
  const [options, setOptions] = useState<{ headline: string; subhead: string }[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [action, setAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // After a render the check runs in the background: the page follows it for a minute.
  const [waitQc, setWaitQc] = useState(0);
  const [fix, setFix] = useState<{ spec: CompositeSpec; changes: string[] } | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [safeGuides, setSafeGuides] = useState(true);
  const [facts, setFacts] = useState(initial.product?.facts ?? '');
  const [factsSaved, setFactsSaved] = useState(true);

  // The facts the words may claim: saved a moment after typing stops (the next redesign / QC uses them).
  useEffect(() => {
    if (factsSaved) return;
    const t = setTimeout(async () => {
      const res = await fetch(`/api/static/${ad.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: { facts } }) }).catch(() => null);
      if (res?.ok) setFactsSaved(true);
    }, 800);
    return () => clearTimeout(t);
  }, [facts, factsSaved, ad.id]);

  /** Language or sizes changed: saved; the files follow at the next Render. */
  async function saveSetting(patch: { language?: string; sizes?: string[] }) {
    const res = await fetch(`/api/static/${ad.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not save.');
    setAd((a) => ({ ...a, ...j.ad }));
    toast.success(patch.sizes ? 'Sizes saved — Render PNGs to make the files.' : 'Language saved — ✦ Redesign or More headlines write in it.');
  }

  async function retry() {
    const r = await fetch(`/api/static/${ad.id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'retry' }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok && j.ad) setAd(j.ad);
    else setError(j.error ?? 'Could not retry.');
  }

  async function restore(versionId: string) {
    const ok = await confirmDialog({
      title: 'Put this version back?',
      message: 'Its design and files come back; what is there now is kept as a version too.',
      confirmLabel: 'Put it back',
    });
    if (!ok) return;
    const res = await fetch(`/api/static/${ad.id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', versionId }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not put it back.');
    setAd(j.ad);
    if (j.ad.spec) setSpec(withSpecDefaults(j.ad.spec));
    history.reset();
    setSaved(true);
    toast.success('Version put back.');
  }

  useEffect(() => {
    void fetch('/api/brand/kit', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => setKit(j.kit ?? null));
  }, []);

  useEffect(() => {
    if (!waitQc || ad.qc) return;
    const t = setTimeout(async () => {
      const r = await fetch(`/api/static/${ad.id}`, { cache: 'no-store' }).catch(() => null);
      const j = r?.ok ? await r.json() : null;
      if (j?.ad) setAd(j.ad);
      setWaitQc((n) => (n > 20 ? 0 : n + 1));
    }, 3000);
    return () => clearTimeout(t);
  }, [waitQc, ad]);

  /** redesign / undo / headlines / variants (app/api/static/[id]/do). */
  async function act(name: 'redesign' | 'undo' | 'headlines' | 'variants' | 'useCard', extra?: Record<string, unknown>) {
    setAction(name);
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/static/${ad.id}/do`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: name, ...extra }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setAction(null);
    if (!res?.ok) {
      setError(j.error ?? 'That did not work.');
      return;
    }
    if (j.options) {
      setOptions(j.options);
      setPicked(new Set());
    }
    if (j.ids) setNotice(`${j.ids.length} variant${j.ids.length > 1 ? 's' : ''} are being made — they appear in Static Ads.`);
    if (j.ad) {
      setAd(j.ad);
      if (j.ad.spec) {
        setSpec(withSpecDefaults(j.ad.spec));
        // A new design from the server: its own undo is "Undo redesign".
        history.reset();
      }
      setSaved(true);
      setWaitQc(1);
    }
  }

  /** The check's issues → a proposed design, shown before anything changes. */
  async function proposeFix() {
    setAction('qcfix');
    setError(null);
    const res = await fetch(`/api/static/${ad.id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'qcfix' }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setAction(null);
    if (!res?.ok || !j.proposal?.spec) setError(j.error ?? 'No fix could be worked out.');
    else setFix({ spec: withSpecDefaults(j.proposal.spec), changes: j.proposal.changes ?? [] });
  }

  /** Apply the proposed fix: one undo step, saved and rendered (and checked again). */
  async function applyFix() {
    if (!fix) return;
    set(() => fix.spec);
    setAction('apply');
    await fetch(`/api/static/${ad.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spec: fix.spec }) });
    setSaved(true);
    const res = await fetch(`/api/static/${ad.id}/render`, { method: 'POST' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setAction(null);
    setFix(null);
    if (j.ad) {
      setAd(j.ad);
      setWaitQc(1);
    }
  }

  /** Keep this ad's reference in the library — alone, or with this design as a proven template. */
  async function saveToLibrary(withDesign: boolean) {
    const res = await fetch('/api/static/references', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adId: ad.id, withDesign }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) setError(j.error ?? 'Could not save.');
    else setNotice(withDesign ? 'Saved to the library with this design — clone it for another product and the design is kept.' : 'Reference saved to the library.');
  }

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return;
    const form = new FormData();
    for (const file of Array.from(files)) form.append('photos', file);
    setAction('photos');
    const res = await fetch(`/api/static/${ad.id}/photos`, { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setAction(null);
    if (!res?.ok) setError(j.error ?? 'Upload failed.');
    else setAd((a) => ({ ...a, product: j.ad.product }));
  }

  // Follow the clone while it is being made, or waits its turn in the queue.
  useEffect(() => {
    if (ad.status !== 'working' && ad.status !== 'queued') return;
    const t = setTimeout(async () => {
      const r = await fetch(`/api/static/${ad.id}`, { cache: 'no-store' }).catch(() => null);
      const j = r?.ok ? await r.json() : null;
      if (j?.ad) {
        setAd(j.ad);
        if (j.ad.spec) setSpec(withSpecDefaults(j.ad.spec));
      }
    }, 2500);
    return () => clearTimeout(t);
  }, [ad]);

  useEffect(() => {
    if (!spec || saved) return;
    const t = setTimeout(() => {
      void fetch(`/api/static/${ad.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spec }) }).then((r) => r.ok && setSaved(true));
    }, 600);
    return () => clearTimeout(t);
  }, [spec, saved, ad.id]);

  // Each edit is an undo step (useUndo); the latest design is kept in a ref so quick edits chain.
  const specRef = useRef(spec);
  useEffect(() => {
    specRef.current = spec;
  }, [spec]);
  const applySpec = useCallback((v: CompositeSpec) => {
    specRef.current = v;
    setSpec(v);
    setSaved(false);
  }, []);
  const history = useUndo(spec, applySpec);
  const { record } = history;
  const set = useCallback(
    (fn: (s: CompositeSpec) => CompositeSpec) => {
      const s = specRef.current;
      if (!s) return;
      record(s);
      const next = fn(s);
      specRef.current = next;
      setSpec(next);
      setSaved(false);
    },
    [record],
  );

  async function render() {
    setBusy(true);
    setError(null);
    // The design must be saved before the server renders it.
    if (!saved && spec) {
      await fetch(`/api/static/${ad.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spec }) });
      setSaved(true);
    }
    const res = await fetch(`/api/static/${ad.id}/render`, { method: 'POST' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Render failed.');
      return;
    }
    setAd(j.ad);
    setWaitQc(1);
  }

  // A failed ad that already has a design can still be fixed and rendered from here.
  const editable = ad.status === 'ready' || (ad.status === 'failed' && Boolean(spec) && Boolean(ad.product?.photos.length));
  const exported = Object.keys(ad.exports).length > 0;
  const zipUrl = (format?: 'jpg') => `/api/static/zip?ids=${ad.id}${format === 'jpg' ? '&format=jpg' : ''}`;
  const header = (
    <header className="mb-6 space-y-4">
      <div className="flex min-w-0 items-start gap-3">
        <IconButton label="Back to Static Ads" href="/static" className="-ml-2 mt-0.5 shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m15 18-6-6 6-6" />
          </svg>
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="mb-1.5 text-caption font-semibold uppercase tracking-[0.08em] text-accent">Static Ads · cloned from a reference</p>
          <EditableName id={ad.id} name={ad.name} onSaved={(name) => setAd((a) => ({ ...a, name }))} />
          {(editable || ad.results) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-secondary text-ink-3">
              {editable && <span className="inline-flex items-center gap-1.5">{saved ? 'Saved' : 'Saving…'}</span>}
              {ad.review && <ReviewBadge review={ad.review} />}
              {ad.results && <ResultsLine r={ad.results} />}
            </div>
          )}
          {ad.review?.comment && (
            <p className="mt-1.5 break-words text-secondary text-ink-2">
              “{ad.review.comment}” <span className="text-ink-3">— {ad.review.by}</span>
            </p>
          )}
        </div>
      </div>
      {editable && (
        <div role="toolbar" aria-label="Ad actions" className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface p-2">
          <UndoButtons undo={history.undo} redo={history.redo} canUndo={history.canUndo} canRedo={history.canRedo} />
          <span className="mx-1 hidden h-6 w-px bg-line sm:block" aria-hidden />
          {ad.previousSpec ? (
            <Button size="sm" variant="ghost" onClick={() => void act('undo')} disabled={Boolean(action) || busy} title="Back to the design before the last redesign">
              {action === 'undo' ? 'Undoing…' : 'Undo redesign'}
            </Button>
          ) : null}
          <Button size="sm" onClick={() => void act('redesign')} disabled={Boolean(action) || busy} title="Claude's different take on the same reference: another layout, other photos, a new angle">
            {action === 'redesign' ? 'Redesigning…' : '✦ Redesign'}
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {exported && <ShareButton ids={[ad.id]} onRevoked={() => toast.success('This ad is no longer shared.')} />}
            <Menu
              label="Download and save"
              items={[
                exported && { label: 'Download ZIP (PNG)', onSelect: () => window.location.assign(zipUrl()) },
                exported && { label: 'Download ZIP (JPG)', onSelect: () => window.location.assign(zipUrl('jpg')) },
                exported && 'divider',
                {
                  label: (
                    <span className="block min-w-0">
                      <span className="block">Save to library as a template</span>
                      <span className="block text-caption font-normal text-ink-3">New products keep this look</span>
                    </span>
                  ),
                  onSelect: () => void saveToLibrary(true),
                },
                {
                  label: (
                    <span className="block min-w-0">
                      <span className="block">Save the reference only</span>
                      <span className="block text-caption font-normal text-ink-3">Designed afresh for each product</span>
                    </span>
                  ),
                  onSelect: () => void saveToLibrary(false),
                },
              ]}
            />
            <Button size="sm" variant="primary" onClick={() => void render()} disabled={busy}>
              {busy ? 'Rendering…' : 'Render PNGs'}
            </Button>
          </div>
        </div>
      )}
    </header>
  );

  if (ad.status === 'working' || ad.status === 'queued' || !spec || !ad.product?.photos.length) {
    return (
      <PageShell width="wide">
        {header}
        {error && (
          <Notice tone="danger" className="mb-4">
            {error}
          </Notice>
        )}
        {ad.status === 'failed' ? (
          <Notice
            tone="danger"
            title="The clone stopped"
            action={
              <Button size="sm" variant="secondary" onClick={() => void retry()} title="Carry on from the step it stopped at">
                Retry
              </Button>
            }
          >
            <span className="break-words">{ad.error}</span>
          </Notice>
        ) : (
          <Notice tone="info">
            <span className="flex items-center gap-2.5">
              <Spinner />
              {ad.status === 'queued'
                ? 'Queued — clones are made one at a time; this one starts when the ones before it finish.'
                : 'Fetching the reference ad and the product, reading the reference with Claude, then rendering every size… (about a minute)'}
            </span>
          </Notice>
        )}
      </PageShell>
    );
  }

  const photos = ad.product.photos;
  const sceneOf = (url: string) => ad.product?.scenes?.find((x) => x.url === url);
  const slotCount = TEMPLATES.find((t) => t.id === spec.template)?.slots ?? 3;
  const fresh = Boolean(ad.exportedAt) && saved;
  const sizes = sizesFor(ad.sizes);
  const w = spec.words;
  const setWord = (key: keyof CompositeSpec['words'], value: string) => set((x) => ({ ...x, words: { ...x.words, [key]: value } }));

  return (
    <PageShell width="wide">
      {header}
      <div className="mb-4 space-y-3 empty:hidden">
        {error && <Notice tone="danger">{error}</Notice>}
        {ad.status === 'failed' && (
          <Notice
            tone="danger"
            action={
              <Button size="sm" variant="secondary" onClick={() => void retry()}>
                Retry
              </Button>
            }
          >
            <span className="break-words">
              It stopped: {ad.error}. Fix the design and press <b>Render PNGs</b>, or retry from where it stopped.
            </span>
          </Notice>
        )}
        {notice && <Notice tone="success">{notice}</Notice>}
        {(() => {
          const fit = (ad as unknown as { layout?: { fitNote?: { fit: string; note: string } } }).layout?.fitNote;
          return fit ? (
            <Notice tone={fit.fit === 'poor' ? 'danger' : 'warn'} title={fit.fit === 'poor' ? 'This template was made for a quite different product.' : 'This template was made for another kind of product.'}>
              {fit.note}
            </Notice>
          ) : null;
        })()}
      </div>

      {previewAt && (
        <Preview
          title={ad.name}
          start={previewAt}
          onClose={() => setPreviewAt(null)}
          items={sizes.map((s) => {
            // The rendered file when it is up to date with the design, else the live design (drawn on its layout canvas).
            const canvas = canvasOf(s);
            return fresh && ad.exports[s.id]
              ? { id: s.id, label: s.label, w: s.w, h: s.h, src: ad.exports[s.id], download: ad.exports[s.id] }
              : { id: s.id, label: s.label, w: canvas.w, h: canvas.h, html: composeHtml(spec, photos, s.id, (u) => u, kit) };
          })}
        />
      )}
      {fix && (
        <FixProposal
          changes={fix.changes}
          busy={action === 'apply'}
          onApply={() => void applyFix()}
          onDismiss={() => setFix(null)}
          preview={
            <div className="flex flex-wrap gap-3">
              {(['4:5', '1:1'] as const).map((r) => {
                const size = SIZES.find((x) => x.id === r)!;
                return (
                  <div key={r} className="text-center">
                    <div style={{ width: 170, height: (170 * size.h) / size.w }} className="overflow-hidden rounded-control border border-line">
                      <iframe title={`fix-${r}`} srcDoc={composeHtml(fix.spec, photos, r, (u) => u, kit)} style={{ width: size.w, height: size.h, transform: `scale(${170 / size.w})`, transformOrigin: '0 0', border: 0, pointerEvents: 'none' }} />
                    </div>
                    <p className="mt-1 text-caption font-normal text-ink-3">{r} with the fix</p>
                  </div>
                );
              })}
            </div>
          }
        />
      )}
      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="min-w-0">
          <div className="flex flex-wrap items-end justify-center gap-5">
            {ad.referenceUrl && (
              <figure className="w-[170px] text-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ad.referenceUrl} alt="" style={{ width: 170 }} className="rounded-control border border-line opacity-90" />
                <figcaption className="mt-2 text-caption font-normal text-ink-3">
                  <span className="inline-flex items-center gap-1">
                    Reference
                    {ad.referenceLink && (
                      <a href={ad.referenceLink} target="_blank" rel="noreferrer" className="text-accent hover:underline" title="Open the original ad">
                        ↗
                      </a>
                    )}
                  </span>
                  {(ad.referenceOptions?.length ?? 0) > 1 && (
                    <span className="mt-1.5 flex flex-wrap justify-center gap-1">
                      {ad.referenceOptions!.map((u, k) => (
                        <button
                          key={u}
                          type="button"
                          disabled={Boolean(action) || u === ad.referenceUrl}
                          onClick={async () => (await confirmDialog({ title: 'Make the design again from this card?', message: 'The current design is kept as a version.', confirmLabel: 'Redesign' })) && void act('useCard', { url: u })}
                          title={u === ad.referenceUrl ? 'The card in use' : `Use card ${k + 1}`}
                          className={cx('overflow-hidden rounded-[6px] border', u === ad.referenceUrl ? 'border-accent ring-2 ring-accent-line' : 'border-line hover:border-line-strong')}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={u} alt="" className="h-9 w-9 object-cover" />
                        </button>
                      ))}
                      <span className="w-full">carousel · {action === 'useCard' ? 'redesigning…' : 'pick a card'}</span>
                    </span>
                  )}
                </figcaption>
              </figure>
            )}
            {sizes.map((s) => {
              const canvas = canvasOf(s);
              const story = shapeOf(s) === 'tall';
              // Small banners are shown larger than their pixels so they can be read; the rest at the preview width.
              const pw = shapeOf(s) === 'strip' ? 360 : shapeOf(s) === 'column' ? 90 : PREVIEW_W;
              return (
                <figure key={s.id} className="max-w-full text-center" style={{ width: Math.max(pw, 150) }}>
                  <button
                    type="button"
                    style={{ width: pw, height: (pw * s.h) / s.w }}
                    onClick={() => setPreviewAt(s.id)}
                    title="Preview full size"
                    aria-label={`Preview ${s.label} full size`}
                    className="relative mx-auto block max-w-full cursor-zoom-in overflow-hidden rounded-control border border-line transition-shadow hover:ring-2 hover:ring-accent-line"
                  >
                    <iframe
                      title={s.id}
                      tabIndex={-1}
                      srcDoc={composeHtml(spec, photos, s.id, (u) => u, kit)}
                      style={{ width: canvas.w, height: canvas.h, transform: `scale(${pw / canvas.w})`, transformOrigin: '0 0', border: 0, pointerEvents: 'none' }}
                    />
                    {story && safeGuides && (
                      // What Reels/Stories cover with their own buttons and caption: keep words out of it.
                      <>
                        <span className="pointer-events-none absolute inset-x-0 top-0 border-b border-dashed border-white/80 bg-black/25" style={{ height: `${STORY_SAFE.top * 100}%` }} />
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-dashed border-white/80 bg-black/25" style={{ height: `${STORY_SAFE.bottom * 100}%` }} />
                      </>
                    )}
                  </button>
                  <figcaption className="mt-2 space-y-0.5 text-caption font-normal text-ink-3">
                    <span className="block">
                      <span className="font-medium text-ink-2">{s.label}</span>
                      <span className="tabular-nums"> · {s.w}×{s.h}</span>
                    </span>
                    {ad.exports[s.id] && (
                      <span className="block">
                        <DownloadLinks url={ad.exports[s.id]} name={`${ad.name} ${s.id.replace(/[:.]/g, 'x').replace('customx', '')}`} fresh={fresh} />
                      </span>
                    )}
                    {templateFor(spec.template, s.id) !== spec.template && <span className="block">stacked for the tall size</span>}
                    {story && (
                      <label className="inline-flex items-center justify-center gap-1.5 pt-0.5">
                        <Checkbox checked={safeGuides} onChange={(e) => setSafeGuides(e.target.checked)} />
                        Reels/Stories safe zones
                      </label>
                    )}
                  </figcaption>
                </figure>
              );
            })}
          </div>

          {/* The photos: click a slot, then a photo. */}
          <div className="mt-6 border-t border-line pt-5">
            <h2 className="text-subsection text-ink">Photos</h2>
            <p className="mb-3 mt-0.5 text-secondary text-ink-3">Click a slot to change its photo; move and zoom it with the sliders.</p>
            <div className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-3">
              {Array.from({ length: slotCount }, (_, i) => {
                const s = spec.slots[i] ?? spec.slots[0];
                const patch = (p: Partial<CompositeSpec['slots'][number]>) => set((x) => ({ ...x, slots: patchSlot(x.slots, i, p) }));
                return (
                  <div key={i} className={cx('min-w-0 rounded-card border p-3', slotPick === i ? 'border-accent ring-2 ring-accent-line' : 'border-line')}>
                    <div className="mb-3 flex items-center gap-3">
                      <button type="button" onClick={() => setSlotPick(slotPick === i ? null : i)} title="Change the photo" className="shrink-0 overflow-hidden rounded-control border border-line hover:ring-2 hover:ring-accent-line">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={photos[s.photo]} alt="" className="h-16 w-16 object-cover" />
                      </button>
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-medium text-ink">{i === 0 ? 'Hero' : `Detail ${i}`}</p>
                        <button type="button" onClick={() => setSlotPick(slotPick === i ? null : i)} className="text-caption font-medium text-accent hover:underline">
                          {slotPick === i ? 'Cancel' : 'Change photo'}
                        </button>
                      </div>
                    </div>
                    <div className="space-y-2.5">
                      <Slider label="Left – right" value={s.x} onChange={(v) => patch({ x: v })} format={(v) => `${v}%`} />
                      <Slider label="Up – down" value={s.y} onChange={(v) => patch({ y: v })} format={(v) => `${v}%`} />
                      <Slider label="Zoom" value={s.zoom} min={1} max={2.5} step={0.05} onChange={(v) => patch({ zoom: v })} format={(v) => `${v.toFixed(2)}×`} />
                      <span title="Show the whole photo; the rest of the slot is filled around it">
                        <Checkbox label="Fit whole photo" className="text-secondary" checked={Boolean(s.fit)} onChange={(e) => patch({ fit: e.target.checked })} />
                      </span>
                      {s.fit && (
                        <Select controlSize="sm" value={s.fitFill ?? 'card'} onChange={(e) => patch({ fitFill: e.target.value as 'card' | 'blur' })} title="What fills the slot around the whole photo" aria-label="Fill around the photo">
                          <option value="card">Card fill</option>
                          <option value="blur">Blur fill</option>
                        </Select>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {slotPick !== null && (
              <div className="rounded-card border border-line bg-subtle p-3">
                <p className="mb-2 text-secondary text-ink-2">Pick the photo for {slotPick === 0 ? 'the hero' : `detail ${slotPick}`}:</p>
                <div className="flex flex-wrap gap-2">
                  {photos.map((p, k) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        set((x) => ({ ...x, slots: patchSlot(x.slots, slotPick, { photo: k, x: 50, y: 50, zoom: 1 }) }));
                        setSlotPick(null);
                      }}
                      className="overflow-hidden rounded-control border border-line bg-surface hover:ring-2 hover:ring-accent-line"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p} alt="" className="h-16 w-16 object-cover" />
                      {sceneOf(p) && (
                        <span className={cx('block text-center text-[12px] font-semibold', sceneOf(p)!.qc?.ok === false ? 'bg-warn-soft text-warn' : 'bg-accent text-white')}>
                          AI{sceneOf(p)!.qc?.ok === false ? ' ⚠' : ''}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <ScenePanel
              adId={ad.id}
              photos={photos}
              scenes={ad.product.scenes ?? []}
              example={ad.product.example ?? ''}
              heroPhoto={spec.slots[0]?.photo ?? 0}
              onMade={(a, asHero) => {
                const next = a as CompositeAd;
                setAd((cur) => ({ ...cur, product: next.product }));
                // The hero made with the example takes the hero slot (one undo step).
                if (asHero && next.product) set((x) => ({ ...x, slots: patchSlot(x.slots, 0, { photo: next.product!.photos.length - 1, x: 50, y: 50, zoom: 1 }) }));
              }}
            />
            <input ref={photoRef} type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void addPhotos(e.target.files)} />
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => photoRef.current?.click()} disabled={Boolean(action)}>
              {action === 'photos' ? 'Uploading…' : `+ Add product photos (${photos.length} now)`}
            </Button>
          </div>
        </Card>

        <Card className="min-w-0 space-y-6">
          <QcPanel
            id={ad.id}
            qc={ad.qc ?? null}
            exported={exported}
            hasFacts={Boolean(ad.product.facts?.trim())}
            onChecked={(a) => setAd(a as CompositeAd)}
            onFix={() => void proposeFix()}
            fixing={action === 'qcfix'}
          />

          <Group title="Settings">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13.5px] font-medium text-ink-2">Language</span>
              <LanguageSelect value={ad.language ?? null} onChange={(v) => void saveSetting({ language: v })} />
            </div>
            <p className="text-caption font-normal text-ink-3">Redesign and More headlines write in it; QC checks it.</p>
            <details className="group rounded-control border border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[13.5px] font-medium text-ink-2">
                <span>Sizes ({sizes.length})</span>
                <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>
                  ›
                </span>
              </summary>
              <div className="border-t border-line p-3">
                <SizePicker value={ad.sizes ?? null} onChange={(ids) => void saveSetting({ sizes: ids })} />
              </div>
            </details>
            <Field label="Layout">
              <Select value={spec.template} onChange={(e) => set((x) => ({ ...x, template: e.target.value as CompositeSpec['template'] }))}>
                {TEMPLATES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
          </Group>

          <Group title="Words">
            <Field label="Headline">
              <Input value={w.headline} onChange={(e) => setWord('headline', e.target.value)} />
            </Field>
            <Field label="Line under it">
              <Input value={w.subhead} onChange={(e) => setWord('subhead', e.target.value)} />
            </Field>
            <div>
              <Button size="sm" variant="secondary" onClick={() => void act('headlines')} disabled={Boolean(action)} title="Six more true headline + subhead pairs, other angles">
                {action === 'headlines' ? 'Writing…' : '✦ More headlines'}
              </Button>
              {options && (
                <div className="mt-3 space-y-1.5">
                  {options.map((o, i) => (
                    <div key={i} className="flex items-start gap-2 rounded-control border border-line px-2.5 py-2 hover:bg-subtle">
                      <span className="mt-0.5" title="Make a variant with this">
                        <Checkbox
                          aria-label="Make a variant with this"
                          checked={picked.has(i)}
                          onChange={(e) =>
                            setPicked((p) => {
                              const n = new Set(p);
                              if (e.target.checked) n.add(i);
                              else n.delete(i);
                              return n;
                            })
                          }
                        />
                      </span>
                      <button type="button" onClick={() => set((x) => ({ ...x, words: { ...x.words, headline: o.headline, subhead: o.subhead } }))} title="Use it here" className="min-w-0 flex-1 text-left">
                        <span className="block break-words text-[13.5px] font-medium leading-snug text-ink">{o.headline}</span>
                        <span className="block break-words text-caption font-normal leading-snug text-ink-3">{o.subhead}</span>
                      </button>
                    </div>
                  ))}
                  <Button
                    size="sm"
                    variant="primary"
                    className="w-full"
                    disabled={!picked.size || Boolean(action)}
                    onClick={() => void act('variants', { pairs: [...picked].map((i) => options[i]) })}
                    title="A copy of this ad per ticked headline, each rendered and checked — to test against each other"
                  >
                    {action === 'variants' ? 'Making…' : `Make ${picked.size || ''} variant${picked.size === 1 ? '' : 's'} from the ticked`}
                  </Button>
                  <p className="text-caption font-normal text-ink-3">Click a headline to use it here; tick several to make test variants.</p>
                </div>
              )}
            </div>
            {(spec.template === 'callouts' || spec.template === 'notes') && (
              <Field label="Features, one per line (up to 5)">
                <Textarea rows={4} value={w.bullets.join('\n')} onChange={(e) => set((x) => ({ ...x, words: { ...x.words, bullets: e.target.value.split('\n') } }))} />
              </Field>
            )}
            {spec.template === 'comparison' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Our column">
                    <Input value={w.usLabel} onChange={(e) => setWord('usLabel', e.target.value)} />
                  </Field>
                  <Field label="Other column" hint="No brand names">
                    <Input value={w.themLabel} onChange={(e) => setWord('themLabel', e.target.value)} />
                  </Field>
                </div>
                <div>
                  <p className="mb-1.5 text-caption font-normal text-ink-3">Rows: a true fact, then tick whichever side has it</p>
                  <div className="space-y-1.5">
                    {[...w.rows, { label: '', us: true, them: false }].slice(0, 5).map((r, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input
                          controlSize="sm"
                          className="min-w-0 flex-1"
                          value={r.label}
                          placeholder="Add a row…"
                          aria-label={`Row ${i + 1}`}
                          onChange={(e) => set((x) => ({ ...x, words: { ...x.words, rows: patchRow(x.words.rows, i, { label: e.target.value }) } }))}
                        />
                        <Checkbox label="us" className="shrink-0 text-secondary" checked={r.us} onChange={(e) => set((x) => ({ ...x, words: { ...x.words, rows: patchRow(x.words.rows, i, { us: e.target.checked }) } }))} />
                        <Checkbox label="them" className="shrink-0 text-secondary" checked={r.them} onChange={(e) => set((x) => ({ ...x, words: { ...x.words, rows: patchRow(x.words.rows, i, { them: e.target.checked }) } }))} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {spec.template === 'testimonial' && (
              <>
                <Field label="A real customer's words" hint="Copy them exactly">
                  <Textarea rows={3} value={w.quote} onChange={(e) => setWord('quote', e.target.value)} />
                </Field>
                <Field label="Their name as they gave it">
                  <Input value={w.author} onChange={(e) => setWord('author', e.target.value)} />
                </Field>
              </>
            )}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              <Field label="Footer left (website)">
                <Input value={w.footLeft} onChange={(e) => setWord('footLeft', e.target.value)} />
              </Field>
              <Field label="Footer left, second line">
                <Input value={w.footLeftSub} onChange={(e) => setWord('footLeftSub', e.target.value)} />
              </Field>
              <Field label="Footer right">
                <Input value={w.footRight} onChange={(e) => setWord('footRight', e.target.value)} />
              </Field>
              <Field label="Button" hint="Leave empty for none">
                <Input value={w.cta} onChange={(e) => setWord('cta', e.target.value)} />
              </Field>
            </div>
          </Group>

          <Group title="Look">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Headline font">
                <Select value={spec.fonts.headline} onChange={(e) => set((x) => ({ ...x, fonts: { ...x.fonts, headline: e.target.value as FontKind } }))}>
                  {FONTS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Second font">
                <Select value={spec.fonts.body} onChange={(e) => set((x) => ({ ...x, fonts: { ...x.fonts, body: e.target.value as FontKind } }))}>
                  {FONTS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <Colour label="Text" value={spec.colors.text} onChange={(v) => set((x) => ({ ...x, colors: { ...x.colors, text: v } }))} />
              <Colour label="Accent" value={spec.colors.accent} onChange={(v) => set((x) => ({ ...x, colors: { ...x.colors, accent: v } }))} />
              <Colour label="Muted" value={spec.colors.muted} onChange={(v) => set((x) => ({ ...x, colors: { ...x.colors, muted: v } }))} />
              <Colour label="Card" value={spec.card.color} onChange={(v) => set((x) => ({ ...x, card: { ...x.card, color: v } }))} />
            </div>
            <Checkbox label="Card behind the words and photos" className="text-secondary" checked={spec.card.on} onChange={(e) => set((x) => ({ ...x, card: { ...x.card, on: e.target.checked } }))} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Checkbox
                label="Blurred photo behind"
                className="text-secondary"
                checked={spec.background.kind === 'blur'}
                onChange={(e) => set((x) => ({ ...x, background: { ...x.background, kind: e.target.checked ? 'blur' : 'solid' } }))}
              />
              {spec.background.kind === 'blur' ? (
                <Select
                  controlSize="sm"
                  className="w-[120px]"
                  aria-label="Photo behind"
                  value={spec.background.photo}
                  onChange={(e) => set((x) => ({ ...x, background: { ...x.background, photo: Number(e.target.value) } }))}
                >
                  {photos.map((_, k) => (
                    <option key={k} value={k}>
                      Photo {k + 1}
                    </option>
                  ))}
                </Select>
              ) : (
                <label className="inline-flex items-center gap-2 text-caption font-normal text-ink-3">
                  Background
                  <input
                    type="color"
                    aria-label="Background colour"
                    value={spec.background.color}
                    onChange={(e) => set((x) => ({ ...x, background: { ...x.background, color: e.target.value } }))}
                    className="h-8 w-10 cursor-pointer rounded-control border border-line-strong"
                  />
                </label>
              )}
            </div>
          </Group>

          <div className="rounded-control border border-line px-3 py-2.5">
            <Checkbox label="Use the brand kit (logo, colours, fonts)" className="text-secondary" checked={spec.useBrand} onChange={(e) => set((x) => ({ ...x, useBrand: e.target.checked }))} disabled={!kit} />
            {!kit && <p className="mt-1 pl-6 text-caption font-normal text-ink-3">Set it up in Static Ads → ⋯ → Brand kit</p>}
          </div>

          <details className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-subsection text-ink">
              <span className="min-w-0">
                Product facts used for the words
                {!factsSaved && <span className="ml-1.5 text-caption font-normal text-ink-3">saving…</span>}
              </span>
              <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>
                ›
              </span>
            </summary>
            <Textarea
              rows={8}
              className="mt-2"
              value={facts}
              aria-label="Product facts"
              onChange={(e) => {
                setFacts(e.target.value);
                setFactsSaved(false);
              }}
              placeholder="What is true of the product — the words, redesigns and QC use only these"
            />
            {ad.product.url && (
              <a href={ad.product.url} target="_blank" rel="noreferrer" className={buttonClass('link', 'sm', 'mt-1.5')}>
                Product page ↗
              </a>
            )}
          </details>
          <VersionList versions={ad.versions ?? []} onRestore={(id) => void restore(id)} />
        </Card>
      </div>
    </PageShell>
  );
}

function patchRow(rows: CompositeSpec['words']['rows'], i: number, patch: Partial<CompositeSpec['words']['rows'][number]>): CompositeSpec['words']['rows'] {
  const out = [...rows];
  while (out.length <= i) out.push({ label: '', us: true, them: false });
  out[i] = { ...out[i], ...patch };
  return out.filter((r, k) => r.label.trim() || k === i);
}

function patchSlot(slots: CompositeSpec['slots'], i: number, patch: Partial<CompositeSpec['slots'][number]>): CompositeSpec['slots'] {
  const out = [...slots];
  while (out.length <= i) out.push({ ...(out[out.length - 1] ?? { photo: 0, x: 50, y: 50, zoom: 1 }) });
  out[i] = { ...out[i], ...patch };
  return out;
}

/** A titled block of the settings column. */
function Group(props: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-line pt-5">
      <h2 className="text-subsection text-ink">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Colour(props: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block min-w-0 text-center">
      <input type="color" value={props.value} onChange={(e) => props.onChange(e.target.value)} aria-label={`${props.label} colour`} className="h-9 w-full cursor-pointer rounded-control border border-line-strong" />
      <span className="mt-1 block truncate text-caption font-normal text-ink-3">{props.label}</span>
    </label>
  );
}

/**
 * Scene photos: the product put in a new setting by an image model, from one
 * of its real photos — for products whose own photos are few or all on white.
 * Each is checked against the real photo (the product must not change, no
 * text or logo added); a flagged one can still be used, knowingly.
 */
function ScenePanel(props: {
  adId: string;
  photos: string[];
  scenes: { url: string; prompt: string; from: number; qc: { ok: boolean; issues: string[] } | null }[];
  example: string;
  heroPhoto: number;
  onMade: (ad: unknown, asHero: boolean) => void;
}) {
  const [example, setExample] = useState(props.example);
  /** Keep the example on the product (scene photos and the words use it). */
  async function saveExample() {
    if (example === props.example) return;
    await fetch(`/api/static/${props.adId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: { example } }) }).catch(() => null);
  }
  /** The hero photo again, in its own setting, with the example printed instead of the placeholders. */
  async function heroWithExample() {
    await saveExample();
    setBusyHero(true);
    setErrorHero(null);
    const res = await fetch(`/api/static/${props.adId}/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: props.heroPhoto, setting: 'the same setting, light and angle as the reference photo', model }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusyHero(false);
    if (!res?.ok) setErrorHero(j.error ?? 'The image model failed.');
    else props.onMade(j.ad, true);
  }
  const [busyHero, setBusyHero] = useState(false);
  const [errorHero, setErrorHero] = useState<string | null>(null);
  const models = useModelOptions();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(0);
  const [setting, setSetting] = useState('');
  const [model, setModel] = useState('default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const real = props.photos.filter((p) => !props.scenes.some((x) => x.url === p));

  async function make() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/static/${props.adId}/scene`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: props.photos.indexOf(real[from] ?? props.photos[0]), setting, model }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'The image model failed.');
    else props.onMade(j.ad, false);
  }

  return (
    <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="group mt-4 rounded-card border border-accent-line bg-accent-soft/40">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-[13.5px] font-medium text-violet-900">
        <span className="min-w-0">
          ✦ Make a scene photo with AI
          {props.scenes.length ? <span className="ml-1.5 font-normal text-ink-3">({props.scenes.length} made)</span> : null}
        </span>
        <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>
          ›
        </span>
      </summary>
      {open && (
        <div className="space-y-4 border-t border-accent-line px-3.5 pb-3.5 pt-3 text-secondary">
          <div className="rounded-control border border-line bg-surface p-3">
            <Field label="Personalised product?" hint="The example to show instead of the photos’ placeholders (YOUR TEAM, 00).">
              <div className="flex flex-wrap gap-2">
                <Input
                  controlSize="sm"
                  className="min-w-[180px] flex-1"
                  value={example}
                  onChange={(e) => setExample(e.target.value)}
                  onBlur={() => void saveExample()}
                  placeholder='e.g. team "BLADES", name "JORDAN", number 17'
                />
                <Button size="sm" variant="accent" disabled={!example.trim() || busyHero} onClick={() => void heroWithExample()} title="Redraw the hero photo with this example printed on it, and use it as the hero">
                  {busyHero ? 'Making… (~1 min)' : '✦ Hero with the example'}
                </Button>
              </div>
            </Field>
            {errorHero && <p className="mt-1.5 text-danger">{errorHero}</p>}
          </div>
          <p className="text-ink-2">Puts the product from one of its real photos into a new setting — for products with few or plain photos. The product must stay exactly the same; each result is checked against the real photo.</p>
          <div>
            <p className="mb-1.5 text-[13.5px] font-medium text-ink-2">From this real photo</p>
            <div className="flex flex-wrap gap-2">
              {real.map((p, k) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={from === k}
                  onClick={() => setFrom(k)}
                  className={cx('overflow-hidden rounded-control border bg-surface', from === k ? 'border-accent ring-2 ring-accent-line' : 'border-line hover:border-line-strong')}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p} alt="" className="h-14 w-14 object-cover" />
                </button>
              ))}
            </div>
          </div>
          <Field label="The setting">
            <Input value={setting} onChange={(e) => setSetting(e.target.value)} placeholder="On a wooden bookshelf at night, a warm desk lamp, books around it" />
          </Field>
          <ModelPicker variant="dropdown" title="Image model" name="scene-model" options={models.image} value={model} onChange={setModel} />
          <Button variant="accent" onClick={() => void make()} disabled={busy}>
            {busy ? 'Making… (about a minute)' : '✦ Make it'}
          </Button>
          {error && <p className="text-danger">{error}</p>}
          {props.scenes.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-3">
              {props.scenes.map((sc) => (
                <div key={sc.url} className="min-w-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sc.url} alt="" className="aspect-square w-full rounded-control border border-line object-cover" />
                  <p className={cx('mt-1 truncate text-caption font-normal', sc.qc?.ok === false ? 'text-warn' : sc.qc ? 'text-success' : 'text-ink-3')} title={sc.qc?.issues.join('\n') || (sc.qc ? 'Product unchanged' : 'Not checked')}>
                    {sc.qc ? (sc.qc.ok ? '✓ Product unchanged' : `⚠ ${sc.qc.issues[0] ?? 'Check it'}`) : 'Not checked'}
                  </p>
                </div>
              ))}
            </div>
          )}
          <p className="text-caption font-normal text-ink-3">A scene photo joins the photos above: pick it for any slot.</p>
        </div>
      )}
    </details>
  );
}
