'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FONTS, PRESETS, RATIOS, drawAd, withDefaults, type StaticLayout } from './layout';
import { CompositeEditor, type CompositeAd } from './CompositeEditor';
import { Preview, type PreviewItem } from './Preview';
import { DownloadLinks, EditableName, FixProposal, QcPanel, ResultsLine, ReviewBadge, ShareButton, type StaticQc, type StaticResults, type StaticReview } from './shared';
import { UndoButtons, useUndo } from './useUndo';
import { Button, Card, Checkbox, confirmDialog, cx, Field, IconButton, Input, Menu, Notice, PageShell, Select, Skeleton, Slider, Textarea, toast } from '@/components/ui';
import { LanguageSelect } from './SizePicker';
import { VersionList, type StaticVersion } from './Versions';

/**
 * One static ad: its picture with the words set by code, previewed at every
 * size at once. Edits save on their own; Export draws each size at full
 * resolution with the same function as the preview and stores the PNGs.
 */

interface Ad {
  id: string;
  kind?: string;
  name: string;
  imageUrl: string;
  layout: Partial<StaticLayout>;
  exports: Record<string, string>;
  exportedAt: string | null;
  qc?: StaticQc | null;
  product?: { title: string; facts: string; photos: string[] } | null;
  results?: StaticResults | null;
  review?: StaticReview | null;
  versions?: StaticVersion[];
  language?: string | null;
}
interface Options {
  headlines: string[];
  sub: string;
  badge: string;
  cta: string;
  bullets: string[];
}

const SWATCHES = ['#e11d48', '#1c1c1a', '#2563eb', '#16a34a', '#f59e0b', '#ffffff'];

export function StaticEditor({ id }: { id: string }) {
  const [ad, setAd] = useState<Ad | null>(null);
  const [layout, setLayout] = useState<StaticLayout | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [fix, setFix] = useState<{ layout: StaticLayout; changes: string[] } | null>(null);
  const [fixBusy, setFixBusy] = useState<string | null>(null);

  /** The check's issues → a proposed layout, shown before anything changes. */
  async function proposeFix() {
    setFixBusy('qcfix');
    const res = await fetch(`/api/static/${id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'qcfix' }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setFixBusy(null);
    if (!res?.ok || !j.proposal?.layout) setError(j.error ?? 'No fix could be worked out.');
    else setFix({ layout: withDefaults(j.proposal.layout), changes: j.proposal.changes ?? [] });
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const canvases = useRef<Record<string, HTMLCanvasElement | null>>({});
  // What the preview shows: the canvases as they are now (the live design).
  const [preview, setPreview] = useState<{ start: string; items: PreviewItem[] } | null>(null);
  function openPreview(start: string) {
    setPreview({
      start,
      items: RATIOS.map((r) => ({ id: r.id, label: r.id, w: r.w, h: r.h, src: canvases.current[r.id]?.toDataURL('image/png') })),
    });
  }

  useEffect(() => {
    void fetch(`/api/static/${id}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!j.ad) return;
        setAd(j.ad);
        setLayout(withDefaults(j.ad.layout));
        const im = new Image();
        im.onload = () => setImg(im);
        im.src = j.ad.imageUrl;
      });
  }, [id]);

  // Every size redrawn on each change: full resolution, shown scaled down.
  useEffect(() => {
    if (!img || !layout) return;
    for (const r of RATIOS) {
      const c = canvases.current[r.id];
      const ctx = c?.getContext('2d');
      if (ctx) drawAd(ctx, img, layout, r.w, r.h);
    }
  }, [img, layout]);

  // Saved a moment after the last edit.
  useEffect(() => {
    if (!layout || saved) return;
    const t = setTimeout(() => {
      void fetch(`/api/static/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ layout }) }).then((r) => r.ok && setSaved(true));
    }, 700);
    return () => clearTimeout(t);
  }, [layout, saved, id]);

  // Each edit is an undo step (useUndo); the latest layout is kept in a ref so quick edits chain.
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  const applyLayout = useCallback((v: StaticLayout) => {
    layoutRef.current = v;
    setLayout(v);
    setSaved(false);
  }, []);
  const history = useUndo(layout, applyLayout);
  const { record } = history;
  const set = useCallback(
    (patch: Partial<StaticLayout>) => {
      const l = layoutRef.current;
      if (!l) return;
      record(l);
      const next = { ...l, ...patch };
      layoutRef.current = next;
      setLayout(next);
      setSaved(false);
    },
    [record],
  );

  async function suggest() {
    setBusy('copy');
    setError(null);
    const res = await fetch(`/api/static/${id}/copy`, { method: 'POST' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Could not write suggestions.');
      return;
    }
    const o: Options = j.options;
    setOptions(o);
    // An empty ad takes the first set at once; a written one keeps its words.
    if (layout && !layout.headline.trim()) set({ headline: o.headlines[0] ?? '', sub: o.sub, badge: o.badge, cta: o.cta || layout.cta, bullets: o.bullets });
  }

  /** The PNG of every size for a layout, drawn here — what the export uploads. */
  async function drawSizes(l: StaticLayout): Promise<FormData> {
    const form = new FormData();
    for (const r of RATIOS) {
      const c = document.createElement('canvas');
      c.width = r.w;
      c.height = r.h;
      drawAd(c.getContext('2d')!, img!, l, r.w, r.h);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
      if (blob) form.append(r.id, new File([blob], `${r.id.replace(/[:.]/g, 'x')}.png`, { type: 'image/png' }));
    }
    return form;
  }

  async function saveLanguage(language: string) {
    const res = await fetch(`/api/static/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not save.');
    setAd(j.ad);
    toast.success('Saved — ✦ Suggest copy writes in it.');
  }

  /** An earlier export back: its words and look and its files (the current ones are kept as a version). */
  async function restore(versionId: string) {
    if (!(await confirmDialog({ title: 'Put this version back?', message: 'Its words, look and files come back; what is there now is kept as a version too.', confirmLabel: 'Put it back' }))) return;
    const res = await fetch(`/api/static/${id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore', versionId }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not put it back.');
    setAd(j.ad);
    setLayout(withDefaults(j.ad.layout));
    history.reset();
    setSaved(true);
    toast.success('Version put back.');
  }

  /** A copy of this ad per ticked headline, each drawn and exported here (the server cannot draw a canvas). */
  async function makeVariants() {
    if (!img || !layout || !picked.size) return;
    setBusy('variants');
    setError(null);
    let made = 0;
    let exported = 0;
    for (const h of picked) {
      const res = await fetch(`/api/static/${id}/do`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'duplicate', layout: { ...layout, headline: h } }),
      }).catch(() => null);
      const j = res ? await res.json().catch(() => ({})) : {};
      if (!res?.ok || !j.ad) {
        setError(j.error ?? 'A variant could not be made.');
        break;
      }
      made += 1;
      const ex = await fetch(`/api/static/${j.ad.id}/export`, { method: 'POST', body: await drawSizes({ ...layout, headline: h }) }).catch(() => null);
      if (ex?.ok) exported += 1;
    }
    setBusy(null);
    setPicked(new Set());
    // Only what really happened: a variant whose export failed is made but has no files yet.
    if (made)
      setNotice(
        exported === made
          ? `${made} variant${made > 1 ? 's' : ''} made and exported — they are in Static Ads.`
          : `${made} variant${made > 1 ? 's' : ''} made, ${exported} exported — open the others in Static Ads and press Export.`,
      );
  }

  async function exportAll() {
    if (!img || !layout) return;
    setBusy('export');
    setError(null);
    const form = new FormData();
    for (const r of RATIOS) {
      const c = document.createElement('canvas');
      c.width = r.w;
      c.height = r.h;
      drawAd(c.getContext('2d')!, img, layout, r.w, r.h);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
      if (blob) form.append(r.id, new File([blob], `${r.id.replace(':', 'x')}.png`, { type: 'image/png' }));
    }
    const res = await fetch(`/api/static/${id}/export`, { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Export failed.');
      return;
    }
    setAd(j.ad);
  }

  // A clone of a reference ad has its own editor (photos per slot, words as type).
  if (ad?.kind === 'composite') return <CompositeEditor initial={ad as unknown as CompositeAd} />;
  if (!ad || !layout)
    return (
      <PageShell width="wide">
        <Skeleton className="mb-6 h-10 w-64" />
        <Skeleton className="h-[420px] w-full" />
      </PageShell>
    );
  const fresh = Boolean(ad.exportedAt) && saved;
  const exported = Object.keys(ad.exports).length > 0;
  const zipUrl = (format?: 'jpg') => `/api/static/zip?ids=${ad.id}${format === 'jpg' ? '&format=jpg' : ''}`;

  return (
    <PageShell width="wide">
      <header className="mb-6 space-y-4">
        <div className="flex min-w-0 items-start gap-3">
          <IconButton label="Back to Static Ads" href="/static" className="-ml-2 mt-0.5 shrink-0">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m15 18-6-6 6-6" />
            </svg>
          </IconButton>
          <div className="min-w-0 flex-1">
            <p className="mb-1.5 text-caption font-semibold uppercase tracking-[0.08em] text-accent">Static Ads</p>
            <EditableName id={ad.id} name={ad.name} onSaved={(name) => setAd((a) => (a ? { ...a, name } : a))} />
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-secondary text-ink-3">
              <span>{saved ? 'Saved' : 'Saving…'}</span>
              {ad.review && <ReviewBadge review={ad.review} />}
              {ad.results && <ResultsLine r={ad.results} />}
            </div>
            {ad.review?.comment && (
              <p className="mt-1.5 break-words text-secondary text-ink-2">
                “{ad.review.comment}” <span className="text-ink-3">— {ad.review.by}</span>
              </p>
            )}
          </div>
        </div>
        <div role="toolbar" aria-label="Ad actions" className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface p-2">
          <UndoButtons undo={history.undo} redo={history.redo} canUndo={history.canUndo} canRedo={history.canRedo} />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {exported && (
              <>
                <ShareButton ids={[ad.id]} onRevoked={() => toast.success('This ad is no longer shared.')} />
                <Menu
                  label="Download"
                  items={[
                    { label: 'Download ZIP (PNG)', onSelect: () => window.location.assign(zipUrl()) },
                    { label: 'Download ZIP (JPG)', onSelect: () => window.location.assign(zipUrl('jpg')) },
                  ]}
                />
              </>
            )}
            <Button size="sm" variant="primary" disabled={Boolean(busy) || !img} onClick={() => void exportAll()}>
              {busy === 'export' ? 'Exporting…' : 'Export all sizes'}
            </Button>
          </div>
        </div>
      </header>
      <div className="mb-4 space-y-3 empty:hidden">
        {error && <Notice tone="danger">{error}</Notice>}
        {notice && <Notice tone="success">{notice}</Notice>}
      </div>
      {fix && (
        <FixProposal
          changes={fix.changes}
          busy={fixBusy === 'apply'}
          onDismiss={() => setFix(null)}
          onApply={async () => {
            // One undo step; then exported (drawn here) and checked again.
            set(fix.layout);
            setFixBusy('apply');
            const res = await fetch(`/api/static/${id}/export`, { method: 'POST', body: await drawSizes(fix.layout) }).catch(() => null);
            const j = res ? await res.json().catch(() => ({})) : {};
            setFixBusy(null);
            setFix(null);
            if (j.ad) setAd(j.ad);
          }}
          preview={<FixPreview img={img} layout={fix.layout} />}
        />
      )}
      {preview && <Preview title={ad.name} items={preview.items} start={preview.start} onClose={() => setPreview(null)} />}

      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* ── The three sizes ── */}
        <Card className="min-w-0">
          <div className="flex flex-wrap items-end justify-center gap-5">
            {RATIOS.map((r) => (
              <figure key={r.id} className="w-[230px] max-w-full text-center">
                <canvas
                  ref={(el) => {
                    canvases.current[r.id] = el;
                  }}
                  width={r.w}
                  height={r.h}
                  style={{ width: 230, height: (230 * r.h) / r.w }}
                  onClick={() => openPreview(r.id)}
                  title="Preview full size"
                  className="mx-auto max-w-full cursor-zoom-in rounded-control border border-line bg-subtle hover:ring-2 hover:ring-accent-line"
                />
                <figcaption className="mt-2 space-y-0.5 text-caption font-normal text-ink-3">
                  <span className="block">
                    <span className="font-medium text-ink-2">
                      {r.label} {r.id}
                    </span>{' '}
                    · {r.use}
                  </span>
                  {ad.exports[r.id] && (
                    <span className="block">
                      <DownloadLinks url={ad.exports[r.id]} name={`${ad.name}-${ad.id.slice(0, 8)}-${r.id.replace(/[:.]/g, 'x')}`} fresh={fresh} />
                    </span>
                  )}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="mx-auto mt-6 max-w-[520px] border-t border-line pt-5">
            <Slider
              label="Which part of the picture stays in the crop"
              value={layout.focusY}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => set({ focusY: v })}
              format={(v) => (v < 0.34 ? 'Top' : v > 0.66 ? 'Bottom' : 'Middle')}
            />
          </div>
        </Card>

        {/* ── The words and the look ── */}
        <Card className="min-w-0 space-y-6">
          <QcPanel
            id={ad.id}
            qc={ad.qc ?? null}
            exported={exported}
            hasFacts={Boolean(ad.product?.facts?.trim())}
            onChecked={(a) => setAd(a as Ad)}
            onFix={() => void proposeFix()}
            fixing={fixBusy === 'qcfix'}
          />
          <ProductFacts
            id={ad.id}
            title={ad.product?.title ?? ''}
            facts={ad.product?.facts ?? ''}
            onSaved={(product) => setAd((a) => (a ? { ...a, product } : a))}
          />
          <Group title="Layout">
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={layout.preset === p.id}
                  onClick={() => set({ preset: p.id })}
                  title={p.detail}
                  className={cx(
                    'min-w-0 truncate rounded-control border px-2.5 py-2 text-left text-[13px] transition-colors',
                    layout.preset === p.id ? 'border-accent-line bg-accent-soft font-medium text-violet-800' : 'border-line text-ink-2 hover:border-line-strong hover:bg-subtle',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </Group>

          <Group
            title="Words"
            action={
              <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void suggest()} title="Claude writes options from the picture and the product facts — only true claims">
                {busy === 'copy' ? 'Writing…' : '✦ Suggest'}
              </Button>
            }
          >
            <Field label="Headline">
              <Textarea rows={2} className="min-h-0" value={layout.headline} onChange={(e) => set({ headline: e.target.value })} />
            </Field>
            {options && options.headlines.length > 0 && (
              <div className="space-y-1.5">
                {options.headlines.map((h) => (
                  <div key={h} className="flex items-start gap-2 rounded-control border border-line px-2.5 py-2 hover:bg-subtle">
                    <span className="mt-0.5" title="Make a variant with this headline">
                      <Checkbox
                        aria-label="Make a variant with this headline"
                        checked={picked.has(h)}
                        onChange={(e) =>
                          setPicked((p) => {
                            const next = new Set(p);
                            if (e.target.checked) next.add(h);
                            else next.delete(h);
                            return next;
                          })
                        }
                      />
                    </span>
                    <button type="button" onClick={() => set({ headline: h })} title="Use it here" className="min-w-0 flex-1 break-words text-left text-[13.5px] leading-snug text-ink">
                      {h}
                    </button>
                  </div>
                ))}
                <Button
                  size="sm"
                  variant="primary"
                  className="w-full"
                  disabled={!picked.size || Boolean(busy)}
                  onClick={() => void makeVariants()}
                  title="A copy of this ad per ticked headline, each exported — to test against each other"
                >
                  {busy === 'variants' ? 'Making…' : `Make ${picked.size || ''} variant${picked.size === 1 ? '' : 's'} from the ticked`}
                </Button>
              </div>
            )}
            <Field label="Line under it">
              <Input value={layout.sub} onChange={(e) => set({ sub: e.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Badge">
                <Input value={layout.badge} onChange={(e) => set({ badge: e.target.value })} placeholder="None" />
              </Field>
              <Field label="Button">
                <Input value={layout.cta} onChange={(e) => set({ cta: e.target.value })} />
              </Field>
            </div>
            {layout.preset === 'callouts' && (
              <Field label="Features, one per line (up to 4)">
                <Textarea rows={4} value={layout.bullets.join('\n')} onChange={(e) => set({ bullets: e.target.value.split('\n') })} />
              </Field>
            )}
          </Group>

          <Group title="Look">
            <Field label="Accent (button, badge)">
              <div className="flex flex-wrap items-center gap-2">
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Accent ${c}`}
                    aria-pressed={layout.accent === c}
                    onClick={() => set({ accent: c })}
                    style={{ background: c }}
                    className={cx('size-7 rounded-full border', layout.accent === c ? 'border-surface ring-2 ring-accent ring-offset-1' : 'border-line-strong')}
                  />
                ))}
                <input type="color" aria-label="Custom accent" value={layout.accent} onChange={(e) => set({ accent: e.target.value })} className="h-8 w-10 cursor-pointer rounded-control border border-line-strong" />
              </div>
            </Field>
            <Field label="Headline font">
              <Select value={layout.font} onChange={(e) => set({ font: e.target.value })} style={{ fontFamily: layout.font }}>
                {FONTS.map((f) => (
                  <option key={f} value={f} style={{ fontFamily: f }}>
                    {f}
                  </option>
                ))}
              </Select>
            </Field>
            <Slider label="Word size" value={layout.textScale} min={0.7} max={1.4} step={0.05} onChange={(v) => set({ textScale: v })} format={(v) => `${Math.round(v * 100)}%`} />
          </Group>
          <Group title="Language of the suggestions">
            <LanguageSelect value={ad.language ?? null} onChange={(v) => void saveLanguage(v)} />
          </Group>
          <VersionList versions={ad.versions ?? []} onRestore={(v) => void restore(v)} />
        </Card>
      </div>
    </PageShell>
  );
}

/** A titled block of the settings column. */
function Group(props: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-line pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subsection text-ink">{props.title}</h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}

/**
 * What is true of the product this picture sells: the words ✦ Suggest may
 * claim and the check holds the ad to. Saved when a field is left.
 */
function ProductFacts(props: { id: string; title: string; facts: string; onSaved: (p: { title: string; facts: string; photos: string[] }) => void }) {
  const [title, setTitle] = useState(props.title);
  const [facts, setFacts] = useState(props.facts);
  async function save() {
    if (title === props.title && facts === props.facts) return;
    const res = await fetch(`/api/static/${props.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: { title, facts } }) }).catch(() => null);
    const j = res?.ok ? await res.json() : null;
    if (j?.ad?.product) props.onSaved(j.ad.product);
  }
  return (
    <details open={!props.facts} className="group rounded-control border border-line">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[13.5px] font-medium text-ink">
        <span className="min-w-0">
          Product facts
          {!props.facts && <span className="ml-1.5 font-normal text-warn">add them for true suggestions</span>}
        </span>
        <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>
          ›
        </span>
      </summary>
      <div className="space-y-3 border-t border-line p-3">
        <Field label="Product name">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => void save()} />
        </Field>
        <Field label="What is true of it, one per line" hint="Material, size, pieces, what it does NOT have">
          <Textarea rows={4} value={facts} onChange={(e) => setFacts(e.target.value)} onBlur={() => void save()} />
        </Field>
      </div>
    </details>
  );
}

/** The proposed layout drawn at 4:5, beside the list of changes. */
function FixPreview(props: { img: HTMLImageElement | null; layout: StaticLayout }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx && props.img) drawAd(ctx, props.img, props.layout, 1080, 1350);
  }, [props.img, props.layout]);
  return <canvas ref={ref} width={1080} height={1350} style={{ width: 170, height: 212 }} className="rounded-control border border-line" />;
}
