'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PHOTO_MOVES, SHOT_METHODS, TEXT_POSITIONS, TEXT_SIZES } from '@/lib/social/schema';
import { motionWarnings } from '@/lib/domain/motion';
import { displayText } from '@/lib/domain/captions';
import { COPIED_END_FRAME_CALLS, madeSeconds } from '@/lib/domain/pricing';
import { AD_KIND_OPTIONS, AdKindPicker, type AdKindId } from '../voice/AdKind';
import { VoiceSelect } from '../voice/VoiceSelect';
import { VoiceLinesEditor, type EditableLine } from '../voice/VoiceLinesEditor';
import { SaveTemplateButton } from '../templates/SaveTemplateButton';
import { ModelPicker, useModelOptions } from '@/components/ModelPicker';
import { safeZone } from '@/lib/domain/safeZone';
import { Badge, Button, Card, CardHeader, CONTROL, CONTROL_SIZE, Field, Menu, Notice, PageHeader, PageShell, SectionHeader, Select, Spinner, confirmDialog } from '@/components/ui';

/* Shapes as stored (see lib/social/schema.ts). Kept loose on purpose: this
   page reads JSON that was written by an earlier version of itself too. */
interface Spec {
  method: (typeof SHOT_METHODS)[number];
  photoIndex: number | null;
  detailPhotoIndex: number | null;
  swap: string;
  useEndFrame: boolean;
  photoMove: (typeof PHOTO_MOVES)[number] | null;
  framePrompt: string;
  motionPrompt: string;
  hasPerson: boolean;
  overlayText: string;
  overlayPosition: (typeof TEXT_POSITIONS)[number];
  overlaySize: (typeof TEXT_SIZES)[number];
}
interface Suggestion extends Spec {
  label: string;
  reason: string;
}
interface Planned extends Spec {
  refIndex: number;
  note: string;
  advice?: string;
  suggestions?: Suggestion[];
}
interface Project {
  id: string;
  name: string;
  productName: string;
  status: string;
  error: string | null;
  styleId: string;
  musicUrl: string | null;
  audioSource: 'reference' | 'music' | 'none' | 'voice';
  adKind: AdKindId;
  voiceId: string | null;
  voiceLines: EditableLine[] | null;
  referenceTranscript: { text: string; words: unknown[] } | null;
  runId: string | null;
  referenceVideoUrl: string;
  sourceUrl: string | null;
  durationS: number;
  photos: { url: string; view?: string; description?: string }[];
  analysis: {
    summary: string;
    pacing: string;
    look: string;
    musicMood: string;
    shots: { index: number; kind: string; subject: string; framing: string; cameraMove: string; action?: string; onScreenText: string; purpose: string; viewNeeded: string | null }[];
    detected: { index: number; startS: number; endS: number; keyframeUrl: string; firstFrameUrl?: string; lastFrameUrl?: string }[];
  } | null;
  plan: {
    product?: string;
    checklist?: { need: string; forShots: number[]; photoIndex: number | null; tip: string }[];
    /** Plans from before shots were copied. */
    coverage?: { view: string; have: boolean; neededByShots: number[]; advice: string }[];
    character: string | null;
    shots: Planned[];
    extraScenes: (Suggestion & { afterRefIndex: number })[];
    skipped?: number[];
    includedExtras?: number[];
  } | null;
}

const WORKING = new Set(['downloading', 'analyzing', 'planning', 'adapting']);
const METHOD_LABEL: Record<Spec['method'], string> = {
  replicate: 'Copy the reference shot (AI)',
  photo: 'Real photo + camera move',
  ai: 'AI scene',
  text: 'Text card',
};

/** The editable part of a shot, with defaults for plans written before a field existed. */
function pickSpec(s: Partial<Spec>): Spec {
  return {
    method: s.method ?? 'replicate',
    photoIndex: s.photoIndex ?? null,
    detailPhotoIndex: s.detailPhotoIndex ?? null,
    swap: s.swap ?? '',
    useEndFrame: s.useEndFrame ?? false,
    photoMove: s.photoMove ?? null,
    framePrompt: s.framePrompt ?? '',
    motionPrompt: s.motionPrompt ?? '',
    hasPerson: s.hasPerson ?? false,
    overlayText: s.overlayText ?? '',
    overlayPosition: s.overlayPosition ?? 'bottom',
    overlaySize: s.overlaySize ?? 'medium',
  };
}

export function SocialProject({ id }: { id: string }) {
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const [wake, setWake] = useState(0);
  const [creating, setCreating] = useState(false);
  // The run's own models for its AI shots, as in the VSL wizard: the
  // environment's default, an API model, or a plan connected on Accounts.
  const [imageModel, setImageModel] = useState('default');
  const [videoModel, setVideoModel] = useState('default');
  const models = useModelOptions();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  // How the server will make the shots, and its unit prices (GET /api/social/:id).
  const [meta, setMeta] = useState<Meta>({
    pipeline: 'prompt',
    prices: { frameUsd: 0.04, copyFrameUsd: 0.15, videoUsdPerSec: 0.07 },
    freeLength: true,
    startEndFrames: false,
  });
  const photoRef = useRef<HTMLInputElement>(null);
  const [voiceBusy, setVoiceBusy] = useState<string | null>(null);
  const [listenUrl, setListenUrl] = useState<string | null>(null);
  const musicRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const res = await fetch(`/api/social/${id}`, { cache: 'no-store' }).catch(() => null);
      if (res?.ok && alive) {
        const j = await res.json();
        setProject(j.project);
        if (j.pipeline) setMeta({ pipeline: j.pipeline, prices: j.prices, freeLength: j.freeLength, startEndFrames: Boolean(j.startEndFrames) });
        if (!WORKING.has(j.project.status)) return;
      }
      if (alive) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, wake]);

  const patch = useCallback(
    async (body: Record<string, unknown>) => {
      setError(null);
      const res = await fetch(`/api/social/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setError(j.error ?? 'Could not save.');
      else setProject(j.project);
    },
    [id],
  );

  async function upload(kind: 'photos' | 'music', files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const form = new FormData();
    for (const f of Array.from(files)) form.append(kind === 'photos' ? 'photos' : 'music', f);
    // Under a voice the music is a bed (ducked while it speaks); otherwise it is the sound itself.
    if (kind === 'music') form.append('as', project?.audioSource === 'voice' ? 'bed' : 'only');
    const res = await fetch(`/api/social/${id}/${kind}`, { method: 'POST', body: form });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error ?? 'Upload failed.');
    setWake((w) => w + 1);
  }

  /** transcribe / rewrite / listen — see app/api/social/[id]/voice. */
  async function voiceAction(action: 'transcribe' | 'rewrite' | 'listen') {
    setVoiceBusy(action);
    setError(null);
    const res = await fetch(`/api/social/${id}/voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setVoiceBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'The voice step failed.');
      return;
    }
    if (j.project) setProject(j.project);
    if (j.audioUrl) setListenUrl(j.audioUrl);
  }

  async function reanalyse() {
    setError(null);
    const res = await fetch(`/api/social/${id}/analyze`, { method: 'POST' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error ?? 'Could not start the analysis.');
    setWake((w) => w + 1);
  }

  async function create() {
    setCreating(true);
    setError(null);
    const res = await fetch(`/api/social/${id}/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        imageProvider: imageModel === 'default' ? null : imageModel,
        videoProvider: videoModel === 'default' ? null : videoModel,
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(j.error ?? 'Could not create.');
      setCreating(false);
      return;
    }
    router.push(`/runs/${j.runId}`);
  }

  if (!project)
    return (
      <PageShell width="default">
        <p className="flex items-center gap-2 text-body text-ink-3">
          <Spinner size={16} /> Loading…
        </p>
      </PageShell>
    );
  const { analysis, plan } = project;
  const working = WORKING.has(project.status);
  const locked = Boolean(project.runId);
  const skipped = new Set(plan?.skipped ?? []);
  const included = new Set(plan?.includedExtras ?? []);
  const kept = plan ? plan.shots.filter((s) => !skipped.has(s.refIndex)) : [];
  const speech = (project.referenceTranscript?.words.length ?? 0) >= 8;
  const final = [...kept, ...(plan?.extraScenes ?? []).filter((_, i) => included.has(i))];
  const cost = (() => {
    const copies = final.filter((s) => s.method === 'replicate');
    const ai = final.filter((s) => s.method === 'ai');
    const byCopy = meta.pipeline === 'copy';
    // The copy route draws end frames too, with the dearer edit model; the
    // prompt route draws one frame per shot from words.
    const copyFrames = byCopy ? copies.reduce((n, s) => n + ((s.useEndFrame || meta.startEndFrames) && analysis?.detected.find((d) => 'refIndex' in s && d.index === s.refIndex)?.lastFrameUrl ? 1 + COPIED_END_FRAME_CALLS : 1), 0) : copies.length;
    const frames = copyFrames + ai.length;
    const secondsOf = (s: Planned) => {
      const ref = analysis?.detected.find((d) => d.index === s.refIndex);
      const len = ref ? ref.endS - ref.startS : 1.5;
      return madeSeconds(meta.freeLength ? Math.max(1, Math.ceil(len - 0.02)) : len <= 4 ? 4 : len <= 5 ? 5 : 8, meta.prices.videoLengths);
    };
    const clipSeconds = [...copies, ...ai].reduce((n, s) => n + secondsOf(s as Planned), 0);
    const usd =
      copyFrames * (byCopy ? meta.prices.copyFrameUsd : meta.prices.frameUsd) +
      ai.length * meta.prices.frameUsd +
      clipSeconds * meta.prices.videoUsdPerSec;
    return { copies: copies.length, ai: ai.length, free: final.length - copies.length - ai.length, frames, usd };
  })();

  // Where the project is: analyse → plan → frames & clips (the run) → export (in the run's editor).
  const stage = !analysis ? 0 : !locked ? 1 : 2;
  const STAGES = ['Analyse', 'Plan shots', 'Frames & clips', 'Export'];
  const missingPhotos = plan?.checklist?.filter((c) => c.photoIndex === null).length ?? 0;

  return (
    <PageShell width="default">
      <PageHeader
        back={{ href: '/videos', label: 'Back to videos' }}
        eyebrow={`${AD_KIND_OPTIONS.find((k) => k.id === project.adKind)?.label ?? 'Social'} · from a reference video`}
        title={<span className="break-words">{project.name}</span>}
        description={
          <>
            {project.productName} ·{' '}
            {project.durationS ? <span className="tabular-nums">{project.durationS.toFixed(2)}s reference</span> : 'reading the video…'}
          </>
        }
        actions={project.runId ? <SaveTemplateButton projectId={project.id} defaultName={project.name} /> : undefined}
      />

      {/* The stage and the one next action, kept in view while the plan scrolls. */}
      <div className="sticky top-14 z-20 -mx-4 md:top-0 mb-6 border-y border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 lg:mx-0 lg:rounded-card lg:border lg:px-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-caption">
            {STAGES.map((label, i) => (
              <li key={label} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden className="hidden h-px w-5 bg-line-strong sm:block" />}
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium ${
                    i < stage ? 'text-success' : i === stage ? 'bg-accent-soft text-accent' : 'text-ink-3'
                  }`}
                >
                  {i < stage ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="m5 12 5 5 9-10" />
                    </svg>
                  ) : (
                    <span aria-hidden className={`size-1.5 rounded-full ${i === stage ? 'bg-accent' : 'bg-line-strong'}`} />
                  )}
                  {label}
                </span>
              </li>
            ))}
          </ol>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            {plan && !locked && (
              <span className="text-caption tabular-nums text-ink-3" title={`${cost.frames} frames + ${cost.copies + cost.ai} clips`}>
                {kept.length} shots · ≈ ${cost.usd.toFixed(2)}
              </span>
            )}
            {locked ? (
              <Button variant="primary" size="sm" href={`/runs/${project.runId}`}>
                Open run →
              </Button>
            ) : plan ? (
              <Button variant="accent" size="sm" disabled={creating || working || kept.length === 0} onClick={() => void create()} title="Frames are drawn first and wait for your review; no clips are made before you approve them">
                {creating ? 'Creating…' : '✦ Create video'}
              </Button>
            ) : working ? (
              <span className="flex items-center gap-2 text-caption text-ink-3">
                <Spinner size={14} /> Working…
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="space-y-6">
        {working && (
          <Notice tone="info">
            <span className="flex items-center gap-2.5">
              <Spinner size={14} />
              {project.status === 'downloading'
                ? 'Downloading the reference video from the link…'
                : project.status === 'adapting'
                  ? 'Adapting the template to your product with Claude, then setting up the shots… (about a minute)'
                  : project.status === 'analyzing'
                    ? 'Cutting the reference into shots and reading them with Claude, then planning the rebuild… (1–3 min)'
                    : 'Planning the rebuild, then rewriting what the reference says for your product…'}
            </span>
          </Notice>
        )}
        {project.status === 'failed' && (
          <Notice
            tone="danger"
            title="Analysis failed"
            action={
              !locked ? (
                <Button size="sm" variant="secondary" onClick={() => void reanalyse()}>
                  Try again
                </Button>
              ) : undefined
            }
          >
            <span className="break-words">{project.error}</span>
          </Notice>
        )}
        {error && <Notice tone="danger">{error}</Notice>}

        {/* ── Reference ─────────────────────────────────────────────────── */}
        <Card className="grid gap-5 sm:grid-cols-[180px_1fr] md:grid-cols-[200px_1fr]">
          {project.referenceVideoUrl ? (
            <video src={project.referenceVideoUrl} controls muted className="mx-auto aspect-[9/16] w-full max-w-[220px] rounded-control bg-black object-contain" />
          ) : (
            <div className="mx-auto grid aspect-[9/16] w-full max-w-[220px] place-items-center rounded-control bg-subtle text-caption text-ink-3">Downloading…</div>
          )}
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-subsection text-ink">Reference video</h2>
              {project.sourceUrl && (
                <a href={project.sourceUrl} target="_blank" rel="noreferrer" className="text-caption font-medium text-accent hover:underline">
                  Source ↗
                </a>
              )}
            </div>
            {analysis ? (
              <dl className="grid gap-x-4 gap-y-2.5 text-secondary sm:grid-cols-[110px_1fr]">
                {(
                  [
                    ['What it is', analysis.summary],
                    ['Pacing', analysis.pacing],
                    ['Look', analysis.look],
                    ['Music mood', analysis.musicMood],
                    ['Shots', String(analysis.detected.length)],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-caption font-medium text-ink-3 sm:pt-px">{k}</dt>
                    <dd className="-mt-2 break-words text-ink-2 sm:mt-0">{v}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-secondary text-ink-3">Waiting for the analysis…</p>
            )}
          </div>
        </Card>

        {/* ── Photos + coverage ─────────────────────────────────────────── */}
        <Card className="space-y-4">
          <CardHeader
            title="Your product photos"
            description={
              plan?.checklist ? (
                <span className="tabular-nums">
                  {plan.checklist.filter((c) => c.photoIndex !== null).length} of {plan.checklist.length} views the AI needs are covered
                </span>
              ) : undefined
            }
            actions={
              !locked && analysis ? (
                <>
                  <input ref={photoRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={(e) => void upload('photos', e.target.files)} />
                  <Button size="sm" variant="secondary" onClick={() => photoRef.current?.click()} disabled={working}>
                    + Add photos &amp; re-plan
                  </Button>
                </>
              ) : undefined
            }
          />
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {project.photos.map((p, i) => (
              <figure key={p.url} className="min-w-0 overflow-hidden rounded-control border border-line bg-surface">
                <button
                  onClick={() => setPreview({ kind: 'image', url: p.url, caption: `Photo #${i} · ${p.view ?? '?'}${p.description ? ` — ${p.description}` : ''}` })}
                  title="Preview"
                  className="block w-full cursor-zoom-in"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.url} alt="" className="aspect-square w-full bg-subtle object-contain" />
                </button>
                <figcaption className="px-2 py-1.5 text-caption leading-snug" title={p.description}>
                  <span className="block truncate font-medium text-ink-2">
                    #{i} · {p.view ?? '…'}
                  </span>
                  {p.description && <span className="line-clamp-2 break-words text-ink-3">{p.description}</span>}
                </figcaption>
              </figure>
            ))}
          </div>
          {plan?.checklist && (
            <details className="group rounded-control border border-line" open={missingPhotos > 0}>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-secondary font-medium text-ink-2 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">
                  Photos the AI needs to copy every shot
                  {missingPhotos > 0 && (
                    <Badge tone="warn" className="ml-2 align-middle">
                      {missingPhotos} missing
                    </Badge>
                  )}
                </span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden className="shrink-0 transition-transform group-open:rotate-180">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <div className="space-y-3 border-t border-line px-3 py-3">
                <p className="text-caption text-ink-3">
                  Each shot is redrawn from the reference frame with your product in it. The AI can only reproduce the parts of your product it has a clear photo of.
                </p>
                <ul className="divide-y divide-line overflow-hidden rounded-control border border-line">
                  {plan.checklist.map((c, i) => {
                    const have = c.photoIndex !== null ? project.photos[c.photoIndex] : undefined;
                    return (
                      <li key={i} className={`flex items-start gap-3 px-3 py-2.5 text-secondary ${have ? '' : 'bg-warn-soft'}`}>
                        <span className={`mt-0.5 shrink-0 ${have ? 'text-success' : 'text-warn'}`} aria-label={have ? 'Covered' : 'Missing'}>
                          {have ? (
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                              <path d="m5 12 5 5 9-10" />
                            </svg>
                          ) : (
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                              <path d="M12 8v5M12 16.5v.5" />
                              <circle cx="12" cy="12" r="9" />
                            </svg>
                          )}
                        </span>
                        <span className="min-w-0 flex-1 break-words">
                          <span className="font-medium text-ink">{c.need}</span>
                          <span className="text-ink-3"> · shot {c.forShots.join(', ')}</span>
                          {have ? <span className="text-success"> · photo #{c.photoIndex}</span> : c.tip && <span className="mt-0.5 block text-caption text-warn">📷 {c.tip}</span>}
                        </span>
                        {have && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={have.url} alt="" className="size-9 shrink-0 rounded-md border border-line bg-surface object-contain" />
                        )}
                      </li>
                    );
                  })}
                </ul>
                {missingPhotos > 0 && (
                  <p className="text-caption text-warn">
                    Missing photos: take them and press <b>+ Add photos &amp; re-plan</b>. Without one, the AI guesses that part of your product.
                  </p>
                )}
              </div>
            </details>
          )}
          {plan && !plan.checklist && !locked && (
            <Notice
              tone="info"
              action={
                <Button size="sm" variant="accent" disabled={working} onClick={() => void reanalyse()}>
                  ✦ Analyse again
                </Button>
              }
            >
              This plan was made by the old version, which rebuilt shots from your photos instead of copying them. Analyse again to copy every shot.
            </Notice>
          )}
        </Card>

        {/* ── Shot plan ─────────────────────────────────────────────────── */}
        {plan && analysis && (
          <section>
            <SectionHeader
              title={
                <>
                  Shot plan{' '}
                  <span className="text-secondary font-normal tabular-nums text-ink-3">
                    {kept.length} of {plan.shots.length} kept
                  </span>
                </>
              }
              description="Left: the reference shot. Right: the same shot, with your product in it."
            />
            <div className="space-y-3">
              {plan.shots.map((s) => {
                const ref = analysis.detected.find((d) => d.index === s.refIndex);
                const info = analysis.shots.find((x) => x.index === s.refIndex);
                return (
                  <ShotRow
                    key={s.refIndex}
                    shot={s}
                    refShot={ref}
                    info={info}
                    photos={project.photos}
                    skipped={skipped.has(s.refIndex)}
                    locked={locked || working}
                    onSpec={(spec) => void patch({ shot: { refIndex: s.refIndex, spec } })}
                    onPreview={setPreview}
                    pipeline={meta.pipeline}
                    startEndFrames={meta.startEndFrames}
                    referenceVideoUrl={project.referenceVideoUrl}
                    onSkip={(skip) =>
                      void patch({
                        skipped: skip ? [...skipped, s.refIndex] : [...skipped].filter((x) => x !== s.refIndex),
                      })
                    }
                  />
                );
              })}
            </div>

            {plan.extraScenes.length > 0 && (
              <Card className="mt-5 space-y-3">
                <h3 className="text-subsection text-ink">Suggested extra scenes</h3>
                <div className="space-y-2">
                  {plan.extraScenes.map((x, i) => (
                    <label key={i} className="flex items-start gap-2.5 text-secondary">
                      <input
                        type="checkbox"
                        disabled={locked || working}
                        checked={included.has(i)}
                        onChange={(e) =>
                          void patch({
                            includedExtras: e.target.checked ? [...included, i] : [...included].filter((v) => v !== i),
                          })
                        }
                        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
                      />
                      <span className="min-w-0 break-words">
                        <span className="font-medium text-ink">{x.label}</span>{' '}
                        <span className="text-ink-3">
                          — {x.reason} · after shot {x.afterRefIndex} · {METHOD_LABEL[x.method]} · 1.5s
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </Card>
            )}
          </section>
        )}

        {/* ── Voice ─────────────────────────────────────────────────────── */}
        {plan && !working && (
          <Card className="space-y-4">
            <CardHeader
              title="Voice"
              description={
                !project.referenceTranscript
                  ? 'What the reference says has not been written down yet.'
                  : !speech
                    ? 'The reference has no voiceover — its sound is music or ambience only.'
                    : 'Left: what the reference says, where it says it. Right: our line in the same place, read by the AI voice. Edit freely — nothing is read until you listen or create.'
              }
            />
            <AdKindPicker value={project.adKind} disabled={locked} onChange={(k) => void patch({ adKind: k })} />
            {speech && project.audioSource === 'reference' && (
              <Notice tone="warn">
                The sound is set to the reference&apos;s own audio: its voice talks about the reference&apos;s product. Pick &quot;New voiceover&quot; under Sound to use our lines.
              </Notice>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {project.voiceLines && (
                <>
                  <VoiceSelect value={project.voiceId} disabled={locked} onChange={(v) => void patch({ voiceId: v })} />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={Boolean(voiceBusy)}
                    onClick={() => void voiceAction('listen')}
                    title="Read our lines with this voice on the reference's beats (ElevenLabs, a few cents)"
                  >
                    {voiceBusy === 'listen' ? 'Reading…' : '▶ Listen'}
                  </Button>
                </>
              )}
              {!locked && (
                <Menu
                  label="More voice actions"
                  items={[
                    project.voiceLines && {
                      label: voiceBusy === 'rewrite' ? 'Rewriting…' : '✦ Rewrite lines from the reference',
                      disabled: Boolean(voiceBusy),
                      onSelect: async () => {
                        if (await confirmDialog({ title: 'Rewrite every line?', message: 'The lines are written again from the reference. Your edits are replaced.', confirmLabel: 'Rewrite' }))
                          void voiceAction('rewrite');
                      },
                    },
                    {
                      label: voiceBusy === 'transcribe' ? 'Listening…' : project.referenceTranscript ? 'Write down the reference again' : 'Write down what the reference says',
                      disabled: Boolean(voiceBusy),
                      onSelect: () => void voiceAction('transcribe'),
                    },
                  ]}
                />
              )}
              {voiceBusy && voiceBusy !== 'listen' && (
                <span className="flex items-center gap-1.5 text-caption text-ink-3">
                  <Spinner size={12} /> {voiceBusy === 'rewrite' ? 'Rewriting…' : 'Listening…'}
                </span>
              )}
              {listenUrl && <audio src={listenUrl} controls autoPlay className="h-9 w-full max-w-72" />}
            </div>
            {project.voiceLines && (
              <VoiceLinesEditor lines={project.voiceLines} disabled={locked} onSave={(index, text) => void patch({ voiceLines: [{ index, text }] })} />
            )}
          </Card>
        )}

        {/* ── Finish ────────────────────────────────────────────────────── */}
        {plan && (
          <Card className="space-y-5">
            <CardHeader title="Sound & models" description="How the video sounds, and which models make its AI shots." />
            <div className="grid gap-5 md:grid-cols-2">
              <Field
                label="Sound"
                hint={
                  project.audioSource === 'voice'
                    ? "Our lines (Voice, above) read by the chosen voice on the reference's beats."
                    : project.audioSource === 'reference'
                      ? "Exactly the reference's sound. Its music belongs to someone else: platforms may mute or claim a posted ad that uses it."
                      : project.audioSource === 'music'
                        ? 'Looped or cut to length, faded at the end.'
                        : 'No sound.'
                }
              >
                <Select disabled={locked} value={project.audioSource} onChange={(e) => void patch({ audioSource: e.target.value })}>
                  <option value="voice" disabled={!project.voiceLines}>
                    New voiceover (our lines, AI voice){project.voiceLines ? '' : ' — no lines yet'}
                  </option>
                  <option value="reference">The reference video&apos;s audio</option>
                  <option value="music" disabled={!project.musicUrl}>
                    My music{project.musicUrl ? '' : ' (upload first)'}
                  </option>
                  <option value="none">Silent</option>
                </Select>
              </Field>
              <div className="min-w-0">
                <p className="mb-1.5 text-caption font-medium text-ink-2">Music</p>
                <input ref={musicRef} type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac" className="hidden" onChange={(e) => void upload('music', e.target.files)} />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="secondary" disabled={locked} onClick={() => musicRef.current?.click()}>
                    {project.musicUrl ? 'Replace music' : '+ Upload music'}
                  </Button>
                  {project.musicUrl && <audio src={project.musicUrl} controls className="h-9 w-full max-w-60" />}
                </div>
              </div>
            </div>
            {!locked && (
              <div className="grid gap-x-4 md:grid-cols-2">
                <ModelPicker variant="dropdown" title="Image model (AI frames)" name="image-model" options={models.image} value={imageModel} onChange={setImageModel} />
                <ModelPicker variant="dropdown" title="Video model (AI clips)" name="video-model" options={models.video} value={videoModel} onChange={setVideoModel} />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <p className="min-w-0 text-caption tabular-nums text-ink-3">
                {cost.copies > 0 && <>{cost.copies} copied shots · </>}
                {cost.ai > 0 && <>{cost.ai} new AI scenes · </>}
                {cost.free > 0 && <>{cost.free} free shots · </>}≈ ${cost.usd.toFixed(2)} ({cost.frames} frames + {cost.copies + cost.ai} clips)
              </p>
              {locked ? (
                <Button variant="primary" href={`/runs/${project.runId}`}>
                  Open run →
                </Button>
              ) : (
                <Button variant="accent" disabled={creating || working || kept.length === 0} onClick={() => void create()}>
                  {creating ? 'Creating…' : '✦ Create video (review frames first)'}
                </Button>
              )}
            </div>
          </Card>
        )}
      </div>
      {preview && <PreviewModal preview={preview} onClose={() => setPreview(null)} />}
    </PageShell>
  );
}

function ShotRow(props: {
  shot: Planned;
  refShot?: { startS: number; endS: number; keyframeUrl: string; firstFrameUrl?: string; lastFrameUrl?: string };
  info?: { kind: string; subject: string; framing: string; cameraMove: string; action?: string; onScreenText: string; purpose: string };
  photos: Project['photos'];
  skipped: boolean;
  locked: boolean;
  onSpec: (spec: Spec) => void;
  onSkip: (skip: boolean) => void;
  onPreview: (p: Preview) => void;
  referenceVideoUrl: string;
  pipeline: Meta['pipeline'];
  startEndFrames: boolean;
}) {
  const { shot: s, refShot, info } = props;
  const [overlay, setOverlay] = useState(s.overlayText);
  const [frame, setFrame] = useState(s.framePrompt);
  const [motion, setMotion] = useState(s.motionPrompt);
  const [swap, setSwap] = useState(s.swap ?? '');
  const [synced, setSynced] = useState(s);
  // Take server changes (a suggestion applied) unless the field is mid-edit.
  if (synced !== s) {
    setOverlay(s.overlayText);
    setSwap(s.swap ?? '');
    setFrame(s.framePrompt);
    setMotion(s.motionPrompt);
    setSynced(s);
  }
  const base = pickSpec(s);
  const save = (partial: Partial<Spec>) => props.onSpec({ ...base, ...partial });
  const photo = s.photoIndex !== null ? props.photos[s.photoIndex] : undefined;
  // Shown to the hundredth, and the length taken from the two shown bounds so
  // start + length = end on screen. Rounded separately to a tenth they did not
  // add up (3.5–6.2s labelled 2.8s).
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const dur = refShot ? r2(r2(refShot.endS) - r2(refShot.startS)) : 0;
  const seconds = Math.max(1, dur);
  const demoOf = (spec: Spec): Demo => ({
    spec,
    photoUrl: spec.photoIndex !== null ? props.photos[spec.photoIndex]?.url : undefined,
    detailUrl: spec.detailPhotoIndex !== null ? props.photos[spec.detailPhotoIndex]?.url : undefined,
    sceneUrl: refShot?.firstFrameUrl,
    sceneEndUrl: refShot?.lastFrameUrl,
    pipeline: props.pipeline,
  });
  // What the shot is now, including unsaved typing in the fields.
  const current = demoOf({ ...base, overlayText: overlay, framePrompt: frame, motionPrompt: motion, swap });
  const copy = s.method === 'replicate';
  // A copied shot is made one of two ways (lib/social/pipeline.ts): drawn from
  // a written prompt (GPT, then Grok), or redrawn from the reference frame.
  const byPrompt = copy && props.pipeline === 'prompt';
  const byCopy = copy && !byPrompt;
  const detail = s.detailPhotoIndex !== null && s.detailPhotoIndex !== undefined ? props.photos[s.detailPhotoIndex] : undefined;
  const inputCls = `${CONTROL} ${CONTROL_SIZE.sm} w-full`;
  const areaCls = `${CONTROL} w-full resize-y px-3 py-2 text-[13px] leading-relaxed`;

  return (
    <div
      className={`grid gap-4 rounded-card border bg-surface p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)] ${
        props.skipped ? 'border-dashed border-line-strong opacity-60' : 'border-line'
      }`}
    >
      {/* Left: the reference shot. */}
      <div className="flex min-w-0 gap-3">
        {refShot && (
          <button
            onClick={() =>
              props.onPreview({
                kind: 'clip',
                url: props.referenceVideoUrl,
                start: refShot.startS,
                end: refShot.endS,
                caption: `Reference shot ${s.refIndex} · ${refShot.startS.toFixed(2)}–${refShot.endS.toFixed(2)}s`,
              })
            }
            title="Play this shot"
            aria-label={`Play reference shot ${s.refIndex}`}
            className="group relative block w-[84px] shrink-0 cursor-pointer sm:w-[100px]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={refShot.keyframeUrl} alt="" className="aspect-[9/16] w-full rounded-control bg-black object-cover" />
            <span className="absolute inset-0 grid place-items-center rounded-control text-white opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
              </svg>
            </span>
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-subsection text-ink">
                Shot {s.refIndex}
                {props.skipped && (
                  <Badge className="ml-2 align-middle" tone="neutral">
                    Removed
                  </Badge>
                )}
              </p>
              {refShot && (
                <p className="text-caption tabular-nums text-ink-3">
                  {refShot.startS.toFixed(2)}–{refShot.endS.toFixed(2)}s · {dur.toFixed(2)}s
                </p>
              )}
            </div>
            <Menu
              label={`Shot ${s.refIndex} actions`}
              items={[{ label: props.skipped ? 'Restore shot' : 'Remove shot', disabled: props.locked, danger: !props.skipped, onSelect: () => props.onSkip(!props.skipped) }]}
            />
          </div>
          {info && (
            <div className="space-y-1 break-words text-caption text-ink-3">
              <p className="text-secondary text-ink-2">{info.subject}</p>
              <p>
                {info.kind.replace('_', ' ')} · {info.framing} · {info.cameraMove}
              </p>
              {info.action && (
                <p>
                  <span className="font-medium text-ink-2">Motion:</span> {info.action}
                </p>
              )}
              {info.onScreenText && (
                <p>
                  <span className="font-medium text-ink-2">Text:</span> “{info.onScreenText}”
                </p>
              )}
              <p>
                <span className="font-medium text-ink-2">Role:</span> {info.purpose}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right: how we make it. */}
      <div className="min-w-0 space-y-3 lg:border-l lg:border-line lg:pl-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="How it is made">
            <Select controlSize="sm" disabled={props.locked} value={s.method} onChange={(e) => save({ method: e.target.value as Spec['method'] })}>
              {SHOT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {METHOD_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
          {s.method !== 'text' && (
            <Field label={copy ? 'Main photo' : 'Photo'}>
              <Select controlSize="sm" disabled={props.locked} value={s.photoIndex ?? ''} onChange={(e) => save({ photoIndex: e.target.value === '' ? null : Number(e.target.value) })} title={copy ? 'Main photo of your product for this shot' : undefined}>
                <option value="">No photo</option>
                {props.photos.map((p, i) => (
                  <option key={p.url} value={i}>
                    Photo #{i} · {p.view ?? '?'}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {(copy || s.method === 'ai') && (
            <Field label="Detail photo">
              <Select controlSize="sm" disabled={props.locked} value={s.detailPhotoIndex ?? ''} onChange={(e) => save({ detailPhotoIndex: e.target.value === '' ? null : Number(e.target.value) })} title="A second photo, of a detail this shot shows close">
                <option value="">No detail photo</option>
                {props.photos.map((p, i) => (
                  <option key={p.url} value={i}>
                    Photo #{i} · {p.view ?? '?'}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {s.method === 'photo' && (
            <Field label="Camera move">
              <Select controlSize="sm" disabled={props.locked} value={s.photoMove ?? 'push-in'} onChange={(e) => save({ photoMove: e.target.value as Spec['photoMove'] })}>
                {PHOTO_MOVES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {(byCopy || s.method === 'ai' || byPrompt) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {byPrompt && <span className="text-caption text-ink-3">GPT draws the frame from the prompt and these photos · Grok animates it</span>}
            {byCopy && (
              <label
                className="flex items-center gap-2 text-caption text-ink-2"
                title="Ticked: an end frame is drawn from this shot's start frame, changed only the way the reference changes (the product turns, a hand enters or leaves), and the video model lands the clip on it. Leave it off for a plain camera push-in: the camera move goes in the motion text (an end frame there can make the model jump-cut to it)."
              >
                <input
                  type="checkbox"
                  disabled={props.locked || !refShot?.lastFrameUrl}
                  checked={Boolean(s.useEndFrame) && Boolean(refShot?.lastFrameUrl)}
                  onChange={(e) => save({ useEndFrame: e.target.checked })}
                  className="size-4 accent-[var(--color-accent)]"
                />
                Clip lands on the end frame
              </label>
            )}
            {s.method === 'ai' && (
              <label className="flex items-center gap-2 text-caption text-ink-2">
                <input type="checkbox" disabled={props.locked} checked={s.hasPerson} onChange={(e) => save({ hasPerson: e.target.checked })} className="size-4 accent-[var(--color-accent)]" />
                Person in shot
              </label>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3 sm:flex-row">
          {copy && refShot?.firstFrameUrl && (
            <button
              onClick={() =>
                props.onPreview({
                  kind: 'spec',
                  demo: current,
                  seconds,
                  caption: byPrompt ? `Shot ${s.refIndex}: the reference frame and the prompt GPT draws from — ${dur.toFixed(2)}s` : `Shot ${s.refIndex}: what the AI receives — ${dur.toFixed(2)}s`,
                })
              }
              title={byPrompt ? 'The reference frame and the prompt' : 'What the AI receives for this shot'}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-control border border-line p-1.5 hover:border-line-strong hover:bg-subtle"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={refShot.firstFrameUrl} alt="" className="h-16 w-9 rounded-md object-cover" />
              <span className="text-secondary text-ink-3">{byPrompt ? '→' : '+'}</span>
              {[photo, detail].filter(Boolean).map((p) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={p!.url} src={p!.url} alt="" className="h-16 w-12 rounded-md bg-surface object-contain" />
              ))}
            </button>
          )}
          {photo && !copy && (
            <button
              onClick={() =>
                props.onPreview(
                  s.method === 'photo'
                    ? {
                        kind: 'spec',
                        demo: current,
                        seconds,
                        caption: `Shot ${s.refIndex} rebuilt · photo #${s.photoIndex} · ${s.photoMove ?? 'push-in'} · ${dur.toFixed(2)}s`,
                      }
                    : { kind: 'image', url: photo.url, caption: `Photo #${s.photoIndex} — given to the image model for this shot` },
                )
              }
              title={s.method === 'photo' ? 'Preview the camera move' : 'Preview'}
              className="group relative size-16 shrink-0 cursor-pointer self-start"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="" className="size-16 rounded-control border border-line bg-surface object-contain" />
              <span className="absolute inset-0 grid place-items-center rounded-control text-body text-white opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
                {s.method === 'photo' ? '▶' : '⤢'}
              </span>
            </button>
          )}
          <div className="min-w-0 flex-1 space-y-3">
            <Field label="On-screen text">
              <input
                disabled={props.locked}
                value={overlay}
                onChange={(e) => setOverlay(e.target.value)}
                onBlur={() => overlay !== s.overlayText && save({ overlayText: overlay })}
                placeholder="Optional"
                className={inputCls}
              />
            </Field>
            {overlay.trim() && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Text position">
                  <Select controlSize="sm" disabled={props.locked} value={s.overlayPosition ?? 'bottom'} onChange={(e) => save({ overlayPosition: e.target.value as Spec['overlayPosition'] })}>
                    {TEXT_POSITIONS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Text size">
                  <Select controlSize="sm" disabled={props.locked} value={s.overlaySize ?? 'medium'} onChange={(e) => save({ overlaySize: e.target.value as Spec['overlaySize'] })}>
                    {TEXT_SIZES.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}
            {byPrompt && (
              <>
                <Field label="Picture prompt" hint="GPT draws the first frame from these words, with the product photos picked above">
                  <textarea disabled={props.locked} rows={5} value={frame} onChange={(e) => setFrame(e.target.value)} onBlur={() => frame !== s.framePrompt && save({ framePrompt: frame })} placeholder="The reference shot described exactly, with your product in it" className={areaCls} />
                </Field>
                <Field label="Motion prompt" hint="Grok animates that frame">
                  <textarea disabled={props.locked} rows={3} value={motion} onChange={(e) => setMotion(e.target.value)} onBlur={() => motion !== s.motionPrompt && save({ motionPrompt: motion })} placeholder="What moves, in order, as in the reference" className={areaCls} />
                </Field>
              </>
            )}
            {byCopy && (
              <>
                <Field label="What changes" hint="Which part of the reference becomes which part of your product. Everything else in the frame is kept.">
                  <textarea disabled={props.locked} rows={3} value={swap} onChange={(e) => setSwap(e.target.value)} onBlur={() => swap !== (s.swap ?? '') && save({ swap })} placeholder="e.g. the bottle becomes your jar" className={areaCls} />
                </Field>
                <Field label="Motion">
                  <textarea disabled={props.locked} rows={2} value={motion} onChange={(e) => setMotion(e.target.value)} onBlur={() => motion !== s.motionPrompt && save({ motionPrompt: motion })} placeholder="Motion, as in the reference" className={areaCls} />
                </Field>
              </>
            )}
            {s.method === 'ai' && (
              <>
                <Field label="Picture">
                  <textarea disabled={props.locked} rows={2} value={frame} onChange={(e) => setFrame(e.target.value)} onBlur={() => frame !== s.framePrompt && save({ framePrompt: frame })} placeholder="What the frame shows" className={areaCls} />
                </Field>
                <Field label="Motion">
                  <textarea disabled={props.locked} rows={2} value={motion} onChange={(e) => setMotion(e.target.value)} onBlur={() => motion !== s.motionPrompt && save({ motionPrompt: motion })} placeholder="What happens in the clip" className={areaCls} />
                </Field>
                {motionWarnings(motion).map((w) => (
                  <p key={w} className="text-caption text-warn">
                    ⚠ {w}
                  </p>
                ))}
              </>
            )}
          </div>
        </div>
        {s.note && <p className="break-words text-caption text-ink-3">{s.note}</p>}
        {s.advice && <Notice tone="warn">⚠ {s.advice}</Notice>}

        {(s.suggestions ?? []).length > 0 && !props.locked && (
          <div className="space-y-2">
            {(s.suggestions ?? []).map((g, i) => (
              <Notice
                key={i}
                tone="warn"
                action={
                  <span className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        props.onPreview({
                          kind: 'compare',
                          current,
                          proposed: demoOf(pickSpec(g)),
                          seconds,
                          title: `Shot ${s.refIndex} · ${g.label}`,
                          reason: g.reason,
                          onUse: () => props.onSpec(pickSpec(g)),
                        })
                      }
                    >
                      Xem thử
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => props.onSpec(pickSpec(g))}>
                      Use this
                    </Button>
                  </span>
                }
              >
                <span className="break-words">
                  <span className="font-medium">💡 {g.label}</span> — {g.reason}
                </span>
              </Notice>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A shot spec plus the photo it points at: enough to show it without saving it. */
interface Demo {
  spec: Spec;
  photoUrl?: string;
  detailUrl?: string;
  /** The reference shot's first and last frames (copied shots). */
  sceneUrl?: string;
  sceneEndUrl?: string;
  pipeline?: Meta['pipeline'];
}

interface Meta {
  pipeline: 'prompt' | 'copy';
  /** videoLengths: the lengths a paid video model really makes; a clip is billed at the next one up. */
  prices: { frameUsd: number; copyFrameUsd: number; videoUsdPerSec: number; videoLengths?: number[] };
  freeLength: boolean;
  /** Every copied shot is drawn as a start + end pair (Settings › QC & auto-fix). */
  startEndFrames: boolean;
}

type Preview =
  | { kind: 'image'; url: string; caption: string }
  | { kind: 'clip'; url: string; start: number; end: number; caption: string }
  | { kind: 'spec'; demo: Demo; seconds: number; caption: string }
  /** A suggestion next to the shot as it is. Nothing is saved until onUse. */
  | { kind: 'compare'; current: Demo; proposed: Demo; seconds: number; title: string; reason: string; onUse: () => void };

/**
 * A CSS stand-in for each camera move, played at the shot's real length. The
 * export renders the moves with ffmpeg, so this shows the framing and pace,
 * not the exact pixels.
 */
const MOVE_FRAMES: Record<NonNullable<Spec['photoMove']>, [string, string]> = {
  'push-in': ['scale(1)', 'scale(1.1)'],
  'pull-out': ['scale(1.1)', 'scale(1)'],
  'pan-left': ['scale(1.15) translateX(4%)', 'scale(1.15) translateX(-4%)'],
  'pan-right': ['scale(1.15) translateX(-4%)', 'scale(1.15) translateX(4%)'],
  'pan-up': ['scale(1.15) translateY(4%)', 'scale(1.15) translateY(-4%)'],
  'pan-down': ['scale(1.15) translateY(-4%)', 'scale(1.15) translateY(4%)'],
};

const MOVE_KEYFRAMES = Object.entries(MOVE_FRAMES)
  .map(([move, [from, to]]) => `@keyframes social-${move} { from { transform: ${from}; } to { transform: ${to}; } }`)
  .join('\n');

/**
 * What a shot spec will look like, in a 9:16 frame, without spending anything:
 * a photo shot plays its camera move; a text card is drawn; an AI shot cannot
 * be shown before it is generated, so it shows the photo the image model gets
 * and the prompts it will follow.
 */
function SpecDemo({ demo, seconds, height }: { demo: Demo; seconds: number; height: string }) {
  const { spec, photoUrl } = demo;
  const text = displayText(spec.overlayText);
  const move = spec.photoMove ?? 'push-in';
  // Where the export puts the text (lib/render/captions.ts): the reference's
  // position and size for a copied shot, a line above the captions otherwise,
  // inside the 9:16 safe zone (lib/domain/safeZone.ts).
  const middle = spec.method === 'text' || spec.overlayPosition === 'middle';
  const zone = safeZone(9, 16);
  const textPlace = middle ? 'top-1/2 -translate-y-1/2' : '';
  const textAt = middle
    ? undefined
    : spec.overlayPosition === 'top'
      ? { top: `${Math.max(0.085, zone.top) * 100}%` }
      : { bottom: `${Math.round((zone.bottom + 0.08) * 100)}%` };
  const textSize = { small: 'text-[12.5px]', medium: 'text-[22px]', large: 'text-[28px]' }[spec.overlaySize ?? 'medium'];
  return (
    <div style={{ height }} className="relative aspect-[9/16] max-w-[44vw] overflow-hidden rounded-control bg-surface">
      {spec.method === 'photo' && photoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photoUrl}
          alt=""
          style={{ animation: `social-${move} ${seconds}s linear infinite` }}
          className="absolute inset-0 h-full w-full object-contain"
        />
      )}
      {spec.method === 'text' && <div className="absolute inset-0 bg-[#111]" />}
      {spec.method === 'replicate' && demo.sceneUrl && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={demo.sceneUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-x-0 bottom-0 bg-black/70 p-2 text-caption leading-snug text-white">
            <p className="mb-1 font-medium text-amber-300">
              {demo.pipeline === 'prompt'
                ? 'GPT draws a new frame like this one from the prompt below, with these product photos; Grok animates it:'
                : `The AI redraws this reference frame${spec.useEndFrame && demo.sceneEndUrl ? ' (and its last frame)' : ''} with your product:`}
            </p>
            <div className="mb-1 flex gap-1">
              {[demo.photoUrl, demo.detailUrl].filter(Boolean).map((u) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={u} src={u} alt="" className="h-12 w-12 rounded bg-white object-contain" />
              ))}
              {spec.useEndFrame && demo.sceneEndUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={demo.sceneEndUrl} alt="" title="Last frame" className="ml-auto h-12 w-7 rounded object-cover" />
              )}
            </div>
            <p className={`text-white/85 ${demo.pipeline === 'prompt' ? 'line-clamp-[9]' : 'line-clamp-4'}`}>
              {(demo.pipeline === 'prompt' ? spec.framePrompt : spec.swap) || '—'}
            </p>
          </div>
        </>
      )}
      {spec.method === 'ai' && (
        <div className="absolute inset-0 flex flex-col bg-canvas p-3 text-caption leading-snug text-ink">
          <p className="mb-2 rounded-md bg-accent-soft px-2 py-1 text-caption font-medium text-accent">
            AI scene: drawn when the video is created (~$0.17)
          </p>
          {photoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photoUrl} alt="" className="mb-2 max-h-[35%] self-center rounded-md border border-line object-contain" />
          )}
          <p className="font-medium text-ink-2">Picture</p>
          <p className="mb-2 overflow-hidden">{spec.framePrompt || '—'}</p>
          <p className="font-medium text-ink-2">Motion</p>
          <p className="overflow-hidden">{spec.motionPrompt || '—'}</p>
        </div>
      )}
      {text && (
        <span
          className={`absolute inset-x-3 text-center font-extrabold leading-tight text-white [-webkit-text-stroke:1.5px_black] [paint-order:stroke_fill] ${textPlace} ${textSize}`}
          style={textAt}
        >
          {text}
        </span>
      )}
    </div>
  );
}

function describe(spec: Spec, photoUrl?: string): string {
  if (spec.method === 'text') return 'Text card';
  if (spec.method === 'replicate') return `Copy of the reference · photo #${spec.photoIndex}${spec.detailPhotoIndex !== null ? ` + #${spec.detailPhotoIndex}` : ''}`;
  if (spec.method === 'ai') return `AI scene${photoUrl ? ` · photo #${spec.photoIndex}` : ''}`;
  return `Real photo #${spec.photoIndex} · ${spec.photoMove ?? 'push-in'}`;
}

/**
 * One shot of the reference, looped. The reference is a single file, so the
 * browser's own controls showed the whole video (0:00 / 0:12) for a 1.87s
 * shot; these controls, the clock and the seek bar are all relative to the shot.
 * Checked every animation frame, not on timeupdate (~4 per second), which ran
 * past the cut into the next shot before looping.
 */
function ShotClip({ url, start, end }: { url: string; start: number; end: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(true);
  const length = end - start;

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = ref.current;
      if (v) {
        if (v.currentTime >= end - 0.02 || v.currentTime < start - 0.05) v.currentTime = start;
        setT(Math.min(length, Math.max(0, v.currentTime - start)));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [start, end, length]);

  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };

  return (
    <div className="flex flex-col items-center">
      <video
        ref={ref}
        src={`${url}#t=${start}`}
        autoPlay
        muted={muted}
        playsInline
        onLoadedMetadata={(e) => {
          e.currentTarget.currentTime = start;
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onClick={toggle}
        className="max-h-[74vh] max-w-[90vw] cursor-pointer rounded-lg bg-black"
      />
      <div className="mt-2 flex w-full max-w-[420px] items-center gap-2.5 text-[13.5px] text-white">
        <button onClick={toggle} className="w-7 cursor-pointer text-[16px]" title={playing ? 'Pause' : 'Play'}>
          {playing ? '❚❚' : '▶'}
        </button>
        <input
          type="range"
          min={0}
          max={length}
          step={0.01}
          value={t}
          onChange={(e) => {
            if (ref.current) ref.current.currentTime = start + Number(e.target.value);
          }}
          className="flex-1 cursor-pointer accent-white"
        />
        <span className="w-[84px] text-right tabular-nums">
          {t.toFixed(2)} / {length.toFixed(2)}s
        </span>
        <button onClick={() => setMuted((m) => !m)} className="cursor-pointer text-[15px]" title={muted ? 'Unmute' : 'Mute'}>
          {muted ? '🔇' : '🔊'}
        </button>
      </div>
    </div>
  );
}

function PreviewModal({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-6" onClick={onClose}>
      <style>{MOVE_KEYFRAMES}</style>
      <div className="flex max-h-full flex-col items-center" onClick={(e) => e.stopPropagation()}>
        {preview.kind === 'image' && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview.url} alt="" className="max-h-[80vh] max-w-[90vw] rounded-lg bg-white object-contain" />
        )}
        {preview.kind === 'clip' && (
          <ShotClip key={`${preview.start}-${preview.end}`} url={preview.url} start={preview.start} end={preview.end} />
        )}
        {preview.kind === 'spec' && <SpecDemo demo={preview.demo} seconds={preview.seconds} height="78vh" />}
        {preview.kind === 'compare' && (
          <>
            <p className="mb-2 text-[15px] font-medium text-white">{preview.title}</p>
            <div className="flex max-w-[94vw] items-start gap-4 overflow-x-auto">
              {[
                { label: 'Hiện tại', demo: preview.current, tone: 'text-white/60' },
                { label: 'Gợi ý', demo: preview.proposed, tone: 'text-amber-300' },
              ].map((side) => (
                <div key={side.label} className="flex flex-col items-center">
                  <p className={`mb-1.5 text-[13.5px] font-medium ${side.tone}`}>
                    {side.label} · {describe(side.demo.spec, side.demo.photoUrl)}
                  </p>
                  <SpecDemo demo={side.demo} seconds={preview.seconds} height="64vh" />
                </div>
              ))}
            </div>
          </>
        )}
        <p className="mt-3 max-w-[min(90vw,640px)] text-center text-[13.5px] text-white/85">
          {preview.kind === 'compare' ? `💡 ${preview.reason}` : preview.caption}
          {(preview.kind === 'spec' || preview.kind === 'compare') && (
            <span className="block text-white/50">
              Approximate preview of the camera moves, at the shot&apos;s length ({preview.seconds.toFixed(2)}s); the export renders them exactly.
            </span>
          )}
        </p>
        <div className="mt-2 flex gap-2">
          {preview.kind === 'compare' && (
            <button
              onClick={() => {
                preview.onUse();
                onClose();
              }}
              className="cursor-pointer rounded-control bg-accent px-3.5 py-1.5 text-secondary font-medium text-white hover:bg-accent-hover"
            >
              Use this
            </button>
          )}
          <button onClick={onClose} className="cursor-pointer rounded-control bg-white/15 px-3.5 py-1.5 text-secondary text-white hover:bg-white/25">
            {preview.kind === 'compare' ? 'Giữ như cũ (Esc)' : 'Close (Esc)'}
          </button>
        </div>
      </div>
    </div>
  );
}
