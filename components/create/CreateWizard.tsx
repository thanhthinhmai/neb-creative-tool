'use client';

import { isSong } from '@/lib/voice/lines';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { NO_VOICE, VOICES, isNoVoice } from '@/lib/domain/voices';
import { STYLES, anchorName } from '@/lib/domain/styles';
import { AD_KIND_OPTIONS, type AdKindId } from '../voice/AdKind';
import { VoiceGrid } from '../voice/VoiceGrid';
import { FindByViews } from './FindByViews';
import { VoiceLinesEditor, type EditableLine } from '../voice/VoiceLinesEditor';
import { ModelPicker, useModelOptions } from '../ModelPicker';
import { useDocPrefill } from '@/components/flo/useDocPrefill';
import { readLibraryProduct } from './readLibraryProduct';
import { useRemakePrefill } from '@/components/videos/useRemakePrefill';
import { ChannelsField, ProjectChannelsField } from '@/components/channels/ChannelPicker';
import { Badge, Button, Empty, Input, Notice, PageHeader, PageShell, Slider, Spinner, Textarea, buttonClass, confirmDialog, cx, toast } from '@/components/ui';

/**
 * The one video creator: a Social reel, a UGC ad or a VSL, made from a proven
 * reference video (or a saved template). The kind is the user's label; it
 * only sets defaults — the voice, the words on screen.
 *
 *   1 Start       kind, source (reference video / template / script), format
 *   2 Product     name, photos, facts, angle, talent  → the analysis starts
 *   3 Shot plan   the reference's shots remade for the product (skip any)
 *   4 Voice       sound, voice, our lines on the reference's beats, words on screen
 *   5 Look        style, models, estimate → the run (frame review first)
 *
 * Backed by a Social project (lib/social): created at the end of step 2 and
 * kept in the URL (?project=), so a reload resumes where it was.
 *
 * Opened with parameters:
 *   /create?script=<text>       "Only a script" chosen; Next opens /vsl?script=<text>, which fills the script box
 *   /create?doc=<document id>   a saved AI Copywriter document becomes the brief (useDocPrefill)
 *   /create?remake=<video id>   remake a library video for another product (useRemakePrefill)
 */

type Source = 'reference' | 'template' | 'script';
type TextMode = 'onscreen' | 'captions' | 'none';
type Sound = 'voice' | 'reference' | 'music' | 'none';

const STEPS = [
  { id: 1, label: 'Start' },
  { id: 2, label: 'Product' },
  { id: 3, label: 'Shot plan' },
  { id: 4, label: 'Voice & words' },
  { id: 5, label: 'Look & create' },
] as const;

/** voice: the kind's voice once one is wanted ("New words + AI voice", a voice card); the creator starts on None. text: with a voice — captions need one. */
const KIND_DEFAULTS: Record<AdKindId, { voice: string; text: TextMode; length: string }> = {
  social: { voice: 'ugc-brielle', text: 'onscreen', length: '10–30s' },
  ugc: { voice: 'ugc-brielle', text: 'captions', length: '15–45s' },
  vsl: { voice: 'house-f1', text: 'captions', length: '45–120s' },
};

const WORKING = new Set(['downloading', 'analyzing', 'planning', 'adapting']);

interface PlannedShot {
  refIndex: number;
  method: 'replicate' | 'photo' | 'ai' | 'text';
  useEndFrame?: boolean;
  hasPerson?: boolean;
  motionPrompt?: string;
  overlayText?: string;
}
interface Project {
  id: string;
  name: string;
  productName: string;
  status: string;
  error: string | null;
  adKind: AdKindId;
  styleId: string;
  aspectRatio: string;
  audioSource: Sound;
  musicUrl: string | null;
  musicVolume: number | null;
  templateId: string | null;
  voiceId: string | null;
  voiceLines: EditableLine[] | null;
  referenceTranscript: { words: unknown[]; text?: string } | null;
  textMode: TextMode;
  runId: string | null;
  referenceVideoUrl: string;
  durationS: number;
  photos: { url: string }[];
  analysis: {
    shots: { index: number; subject: string }[];
    detected: { index: number; startS: number; endS: number; keyframeUrl: string }[];
  } | null;
  plan: { shots: PlannedShot[]; skipped?: number[] } | null;
}
interface TemplateRow {
  adKind?: string;
  productKind?: string | null;
  id: string;
  name: string;
  description: string | null;
  durationS: number;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  shots: number;
  aspectRatio?: string;
}
interface Estimate {
  lines: { key: string; label: string; detail: string; credits: number }[];
  total: number;
}

export function CreateWizard() {
  const router = useRouter();
  const params = useSearchParams();
  const projectId = params.get('project');
  // Opened from the Template page (Use): that template chosen, straight to the product.
  const templateParam = params.get('template');
  // Handed a script (the AI Copywriter): "Only a script", carried on to the script wizard.
  const scriptParam = params.get('script');
  // "Clone this" on a competitor's video (/channels): its link filled in as the reference.
  const linkParam = params.get('link');
  // With it, the library product it is made for (Best sellers, Trends): its page read into step 2.
  const productParam = params.get('product');
  const models = useModelOptions();

  // ── Before the project exists (steps 1–2) ──
  // Reopened from the URL (?project=): resume at the plan.
  const [step, setStep] = useState(projectId ? 3 : templateParam ? 2 : 1);
  const [kindChoice, setKind] = useState<AdKindId>('ugc');
  const [source, setSource] = useState<Source>(templateParam ? 'template' : scriptParam ? 'script' : 'reference');
  const [aspect, setAspect] = useState('9:16');
  const [link, setLink] = useState(linkParam ?? '');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [reading, setReading] = useState<'busy' | string | null>(productParam && !projectId ? 'busy' : null);
  // Files picked here, or image links pasted (the server downloads those: lib/api/fetchUrl.ts formFiles).
  const [photos, setPhotos] = useState<(File | string)[]>([]);
  const [photoLink, setPhotoLink] = useState('');
  const [photoLinkError, setPhotoLinkError] = useState<string | null>(null);
  // Links whose picture does not show here (a shop refusing hot-linking): they may still download on the server.
  const [noPreview, setNoPreview] = useState<Set<string>>(new Set());
  const [productName, setProductName] = useState('');
  const [facts, setFacts] = useState('');
  // The library product's facts as they were read (null = not from the library), and whether what is changed here goes back to it.
  const [factsWere, setFactsWere] = useState<string | null>(null);
  const [keepFacts, setKeepFacts] = useState(true);
  const [brief, setBrief] = useState('');
  // A saved AI Copywriter document (?doc=) becomes the brief.
  useDocPrefill((body) => setBrief(body));
  const [talent, setTalent] = useState('');
  // Our channels the video is meant for (video_targets): saved on the project, carried to its run.
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(templateParam);
  // Does the chosen template suit this product (a warning only; checked when leaving the product step).
  const [fit, setFit] = useState<{ fit: 'good' | 'stretch' | 'poor'; note: string } | null>(null);
  // Choices kept locally until there is a project (the template path never has one before create).
  // Voice "None" by default: no AI voice until one is picked.
  const [voiceId, setVoiceId] = useState<string>(NO_VOICE);
  const [textMode, setTextMode] = useState<TextMode>('onscreen');
  const [imageModel, setImageModel] = useState('default');
  const [videoModel, setVideoModel] = useState('default');

  // ── The project (steps 3–5) ──
  const [project, setProject] = useState<Project | null>(null);
  const [wake, setWake] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listenUrl, setListenUrl] = useState<string | null>(null);
  // The estimate the server will hold (one estimator: lib/social/build.ts).
  const [estimate, setEstimate] = useState<Estimate | null>(null);

  useEffect(() => {
    // A competitor's video sent here by "Clone this" (/channels) is cloned as Social (still changeable at step 1).
    if (linkParam) pickKind('social');
    void fetch('/api/social/templates', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) return;
        setTemplates(j.templates ?? []);
        // The template's own kind is the starting choice (still changeable at step 1).
        const t = (j.templates ?? []).find((x: TemplateRow) => x.id === templateParam);
        if (t?.adKind && ['social', 'ugc', 'vsl'].includes(t.adKind)) pickKind(t.adKind as AdKindId);
      });
    // Once, on opening: the list, and the kind of a template the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!productParam || projectId) return;
    let alive = true;
    void readLibraryProduct(productParam).then((p) => {
      if (!alive) return;
      if ('error' in p) return setReading(p.error);
      // What was typed or picked while its page was read stays.
      setProductName((cur) => cur || p.name);
      setFacts((cur) => cur || p.facts);
      setFactsWere(p.facts);
      setPhotos((cur) => (cur.length ? cur : p.photos));
      setReading(null);
    });
    return () => {
      alive = false;
    };
    // Once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the project while it is being analysed or adapted.
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const res = await fetch(`/api/social/${projectId}`, { cache: 'no-store' }).catch(() => null);
      if (res?.ok && alive) {
        const j = await res.json();
        const p: Project = j.project;
        setProject(p);
        // A template project goes straight to its run.
        if (p.runId && p.status === 'created' && source === 'template') {
          router.push(`/runs/${p.runId}`);
          return;
        }
        if (!WORKING.has(p.status)) return;
      }
      if (alive) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [projectId, wake, router, source]);

  const patch = useCallback(
    async (body: Record<string, unknown>) => {
      if (!projectId) return;
      setError(null);
      const res = await fetch(`/api/social/${projectId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setError(j.error ?? 'Could not save.');
      else setProject(j.project);
    },
    [projectId],
  );

  function pickKind(k: AdKindId) {
    setKind(k);
    // None stays None; a picked voice becomes the new kind's voice. Captions only follow a voice.
    const v = isNoVoice(project?.voiceId ?? voiceId) ? NO_VOICE : KIND_DEFAULTS[k].voice;
    const t: TextMode = isNoVoice(v) && KIND_DEFAULTS[k].text === 'captions' ? 'onscreen' : KIND_DEFAULTS[k].text;
    setVoiceId(v);
    setTextMode(t);
    if (project && !project.runId) void patch({ adKind: k, voiceId: v, textMode: t });
  }
  // "Remake for another product" from the library (?remake=<video id>).
  useRemakePrefill({ pickKind, setAspect, setLink, setVideoFile, setVoiceId, setTextMode, setTalent, setStep });

  /** Facts changed here, kept on the library product; the video itself never waits on it. */
  async function carryFacts() {
    if (!productParam || factsWere === null || !keepFacts || facts.trim() === factsWere.trim()) return;
    const res = await fetch(`/api/products/${productParam}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ facts, factsWere }),
    }).catch(() => null);
    if (res?.ok) setFactsWere(facts);
    else toast.error(`The product's facts were not saved: ${(await res?.json().catch(() => null))?.error ?? 'the app did not answer.'}`);
  }

  async function analyse() {
    setBusy('analyse');
    setError(null);
    const form = new FormData();
    if (videoFile) form.append('video', videoFile);
    else form.append('videoLink', link.trim());
    for (const p of photos) form.append('photos', p);
    form.append('productName', productName.trim());
    form.append('brief', brief);
    form.append('productFacts', facts);
    form.append('talent', talent);
    if (productParam) form.append('productId', productParam);
    form.append('aspectRatio', aspect);
    form.append('adKind', kind);
    form.append('voiceId', voiceId);
    form.append('textMode', textMode);
    for (const c of channelIds) form.append('channelIds', c);
    const res = await fetch('/api/social', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Could not start.');
      return;
    }
    void carryFacts();
    router.replace(`/create?project=${j.project.id}`);
    setStep(3);
  }

  async function createFromTemplate() {
    if (!templateId) return;
    setBusy('create');
    setError(null);
    const form = new FormData();
    for (const p of photos) form.append('photos', p);
    form.append('productName', productName.trim());
    form.append('notes', brief);
    if (productParam) form.append('productId', productParam);
    form.append('productFacts', facts);
    form.append('talent', talent);
    form.append('adKind', kind);
    form.append('voiceId', voiceId);
    form.append('textMode', textMode);
    for (const c of channelIds) form.append('channelIds', c);
    form.append('imageProvider', imageModel);
    form.append('videoProvider', videoModel);
    const res = await fetch(`/api/social/templates/${templateId}/use`, { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(null);
      setError(j.error ?? 'Could not start.');
      return;
    }
    void carryFacts();
    // The project now reports its own progress (adapting → created / failed).
    setBusy(null);
    router.replace(`/create?project=${j.projectId}`);
  }

  async function create() {
    if (!projectId) return;
    setBusy('create');
    setError(null);
    const res = await fetch(`/api/social/${projectId}/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imageProvider: imageModel === 'default' ? null : imageModel, videoProvider: videoModel === 'default' ? null : videoModel }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(null);
      setError(j.error ?? 'Could not create.');
      return;
    }
    router.push(`/runs/${j.runId}`);
  }

  async function voiceAction(action: 'transcribe' | 'rewrite' | 'listen') {
    if (!projectId) return;
    setBusy(action);
    setError(null);
    const res = await fetch(`/api/social/${projectId}/voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'The voice step failed.');
      return;
    }
    if (j.project) setProject(j.project);
    if (j.audioUrl) setListenUrl(j.audioUrl);
  }

  // ── Derived ──
  const kind = project?.adKind ?? kindChoice;
  const working = Boolean(project && WORKING.has(project.status));
  const locked = Boolean(project?.runId);
  const shots = useMemo(() => project?.analysis?.detected ?? [], [project?.analysis?.detected]);
  const skipped = useMemo(() => new Set(project?.plan?.skipped ?? []), [project?.plan?.skipped]);
  const kept = (project?.plan?.shots ?? []).filter((s) => !skipped.has(s.refIndex));
  // Skipped shots leave the video (lib/social/build.ts clonePieces): the summary counts what stays.
  const keptS = skipped.size
    ? kept.reduce((t, s) => {
        const d = shots.find((x) => x.index === s.refIndex);
        return t + (d ? d.endS - d.startS : 0);
      }, 0)
    : (project?.durationS ?? 0);
  const speech = (project?.referenceTranscript?.words.length ?? 0) >= 8;
  const effVoice = project?.voiceId ?? voiceId;
  const effText = project?.textMode ?? textMode;
  const voice = VOICES.find((v) => v.id === effVoice);
  const template = templates.find((t) => t.id === templateId);
  const photoUrls = useMemo(() => photos.map((f) => (typeof f === 'string' ? f : URL.createObjectURL(f))), [photos]);

  /** Add the image links pasted (several at once, split by spaces, commas or lines). */
  function addPhotoLinks() {
    const links = photoLink.match(/https?:\/\/[^\s,;|"'<>]+/gi) ?? [];
    if (!links.length) return setPhotoLinkError('Paste an image link starting with https://');
    setPhotoLinkError(null);
    setPhotos((p) => [...p, ...links.filter((l) => !p.includes(l))].slice(0, 10));
    setPhotoLink('');
  }
  const localVideo = useMemo(() => (videoFile ? URL.createObjectURL(videoFile) : null), [videoFile]);

  // A project made from a template (also after a reload, when the page no longer knows it started there).
  const fromTemplate = source === 'template' || Boolean(project?.templateId);
  const aiShots = kept.filter((s) => s.method === 'ai').length;
  const skipKey = JSON.stringify(project?.plan?.skipped ?? []);

  // The estimate the run will hold, from the server: the plan's (skipped shots
  // included) or the template's. Read again when the plan changes.
  useEffect(() => {
    const base = projectId ? `/api/social/${projectId}/estimate` : source === 'template' && templateId ? `/api/social/templates/${templateId}/estimate` : null;
    if (!base) return;
    // Priced at the models picked below: gpt-image or a plan account cost differently from fal.
    const q = new URLSearchParams();
    if (imageModel !== 'default') q.set('image', imageModel);
    if (videoModel !== 'default') q.set('video', videoModel);
    const url = q.size ? `${base}?${q}` : base;
    let alive = true;
    void fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setEstimate(j?.estimate ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projectId, source, templateId, skipKey, project?.status, imageModel, videoModel]);

  const canNext1 = source === 'reference' ? Boolean(videoFile || /^https?:\/\/\S+\.\S+/.test(link.trim())) : source === 'template' ? Boolean(templateId) : true;
  const canNext2 = Boolean(productName.trim() && (photos.length || project));
  const stepOpen = (id: number) => {
    if (id <= 2) return !project;
    if (source === 'template') return id >= 4 && !project && canNext1 && canNext2;
    return Boolean(project);
  };

  function next() {
    if (step === 1 && source === 'script') {
      router.push(scriptParam ? `/vsl?script=${encodeURIComponent(scriptParam)}` : '/vsl');
      return;
    }
    if (step === 2 && source === 'reference' && !project) {
      void analyse();
      return;
    }
    if (step === 2 && source === 'template') {
      // Checked in the background while the next step is open.
      if (templateId && productName.trim()) {
        setFit(null);
        void fetch('/api/templates/fit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'video', id: templateId, productName: productName.trim(), facts }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => j?.fit && setFit(j.fit))
          .catch(() => {});
      }
      setStep(4);
      return;
    }
    setStep((s) => Math.min(5, s + 1));
  }

  const current = STEPS.find((s) => s.id === step) ?? STEPS[0];

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Create"
        title={<span className="block max-w-full break-words">{project?.name ?? 'New video ad'}</span>}
        description={
          project ? undefined : 'Remake a proven video for your product — Social, UGC or VSL. The frames wait for your review before any clip is made.'
        }
        actions={
          project ? (
            <Button href="/create" size="sm">
              + New video
            </Button>
          ) : undefined
        }
      />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <section className="min-w-0 rounded-card border border-line bg-surface shadow-card">
          {/* Stepper: five steps from sm up; "Step n of 5" with a bar on a phone. */}
          <div className="border-b border-line px-4 py-3 sm:hidden">
            <div className="flex items-center justify-between text-[13.5px]">
              <span className="font-medium text-ink">{current.label}</span>
              <span className="tabular-nums text-ink-3">
                Step {step} of {STEPS.length}
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-subtle">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${(step / STEPS.length) * 100}%` }} />
            </div>
          </div>
          <div className="hidden grid-cols-5 border-b border-line sm:grid">
            {STEPS.map((s) => {
              const active = step === s.id;
              const complete = s.id < step;
              const open = s.id === step || stepOpen(s.id);
              const hidden = source === 'template' && s.id === 3;
              return (
                <button
                  key={s.id}
                  disabled={!open || hidden}
                  onClick={() => setStep(s.id)}
                  aria-current={active ? 'step' : undefined}
                  className={cx(
                    'flex min-w-0 items-center justify-center gap-2 border-b-2 px-2 py-3.5 text-[14px] transition-colors disabled:cursor-not-allowed',
                    active ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-3 hover:text-ink',
                    (!open || hidden) && 'text-ink-4',
                  )}
                >
                  <span
                    className={cx(
                      'grid size-6 shrink-0 place-items-center rounded-full text-[12.5px] font-medium tabular-nums',
                      complete ? 'bg-success-soft text-success' : active ? 'bg-accent text-white' : 'bg-subtle text-ink-3',
                    )}
                  >
                    {complete ? '✓' : s.id}
                  </span>
                  <span className="min-w-0 text-left leading-tight">{s.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-4 sm:p-6">
            {error && (
              <Notice tone="danger" className="mb-4">
                {error}
              </Notice>
            )}
            {/* A failure on any step says what happened (step 3 has its own Try again for a clone). */}
            {project?.status === 'failed' && step !== 3 && (
              <Notice
                tone="danger"
                className="mb-4"
                title={project.templateId ? 'The video could not be made from the template.' : 'This failed.'}
                action={
                  project.templateId ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => (photos.length && templateId ? void createFromTemplate() : router.push(`/create?template=${project.templateId}`))}
                    >
                      Start again from the template
                    </Button>
                  ) : undefined
                }
              >
                <span className="break-words">{project.error}</span>
              </Notice>
            )}
            {/* A template made for another kind of product: from the voice step on, before anything is made. */}
            {step >= 4 && source === 'template' && !project && fit && fit.fit !== 'good' && (
              <Notice
                tone={fit.fit === 'poor' ? 'danger' : 'warn'}
                className="mb-4"
                title={fit.fit === 'poor' ? 'This template was made for a quite different product.' : 'This template was made for another kind of product.'}
              >
                {fit.note}
                {template?.productKind ? <span className="mt-0.5 block text-caption opacity-80">Made for: {template.productKind}</span> : null}
              </Notice>
            )}

            {/* ── 1. Start ── */}
            {step === 1 && (
              <div className="space-y-6">
                <Block title="What are you making?" hint="Sets the defaults — the voice and the words on screen. Everything stays editable.">
                  <div className="grid gap-3 md:grid-cols-3">
                    {AD_KIND_OPTIONS.map((k) => (
                      <Card key={k.id} selected={kind === k.id} onClick={() => pickKind(k.id)}>
                        <span className="block text-[15px] font-semibold text-ink">{k.label}</span>
                        <span className="mt-1 block text-[13.5px] leading-snug text-ink-2">{k.detail}</span>
                        <span className="mt-auto block pt-2 text-caption text-ink-3">Usually {KIND_DEFAULTS[k.id].length}</span>
                      </Card>
                    ))}
                  </div>
                </Block>
                <Block title="Start from">
                  <div className="grid gap-3 md:grid-cols-3">
                    <Card selected={source === 'reference'} onClick={() => setSource('reference')}>
                      <SourceTitle icon="video">A reference video</SourceTitle>
                      <span className="mt-1 block text-[13.5px] leading-snug text-ink-2">
                        A link or a file. Its shots, timing and words are remade for your product.
                      </span>
                      <span className="mt-auto pt-2">
                        <Badge tone="success">Recommended</Badge>
                      </span>
                    </Card>
                    <Card selected={source === 'template'} onClick={() => setSource('template')}>
                      <SourceTitle icon="template">A saved template</SourceTitle>
                      <span className="mt-1 block text-[13.5px] leading-snug text-ink-2">
                        A clone that already worked, with its QC notes. No analysis needed.
                      </span>
                    </Card>
                    <Card selected={source === 'script'} onClick={() => setSource('script')}>
                      <SourceTitle icon="script">Only a script</SourceTitle>
                      <span className="mt-1 block text-[13.5px] leading-snug text-ink-2">
                        No reference: the voice sets the cuts and the AI plans every shot. Opens the script wizard.
                      </span>
                    </Card>
                  </div>
                </Block>
                {source === 'reference' && (
                  <Block title="Reference video" hint="Instagram, TikTok, YouTube Shorts, Facebook — or upload the file.">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        value={link}
                        disabled={Boolean(videoFile)}
                        onChange={(e) => setLink(e.target.value)}
                        placeholder="Paste a link…"
                        className="min-w-0 flex-1"
                      />
                      <label className={buttonClass('secondary', 'md', 'min-w-0 max-w-full shrink-0 sm:max-w-[240px]')} title={videoFile?.name}>
                        <span className="truncate">{videoFile ? `✓ ${videoFile.name}` : 'or upload a file'}</span>
                        <input
                          type="file"
                          accept="video/mp4,video/quicktime,video/webm"
                          className="hidden"
                          onChange={(e) => setVideoFile(e.target.files?.[0] ?? null)}
                        />
                      </label>
                    </div>
                    {/* Next stays greyed until there is a video: say why, rather than a button that does nothing. */}
                    {!videoFile && link.trim() && !canNext1 && (
                      <p className="mt-2 text-[13.5px] text-danger">
                        That is not a link. Paste the post&apos;s full address (starting with https://), or upload the video file.
                      </p>
                    )}
                    {!videoFile && !link.trim() && <p className="mt-2 text-[13.5px] text-ink-3">Paste a link or upload a file to go on.</p>}
                    {!videoFile && <FindByViews onPick={(url) => setLink(url)} />}
                    {/* Many references at once: a file, one row per video (lib/social/batch.ts startImport). */}
                    <Link href="/create/import" className="mt-2 flex w-fit items-center gap-1 text-[14px] font-medium text-accent hover:underline">
                      Many videos at once — import a CSV or Excel file →
                    </Link>
                  </Block>
                )}
                {source === 'template' && (
                  <Block title="Template">
                    {templates.length ? (
                      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                        {templates.map((t) => (
                          <Card key={t.id} selected={templateId === t.id} onClick={() => setTemplateId(t.id)} padded={false}>
                            {t.thumbnailUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={t.thumbnailUrl}
                                alt=""
                                className="aspect-[4/5] w-full rounded-t-[calc(var(--radius-control)-1px)] bg-ink object-cover"
                              />
                            ) : (
                              <span className="block aspect-[4/5] w-full rounded-t-[calc(var(--radius-control)-1px)] bg-subtle" />
                            )}
                            <span className="block w-full px-3 pb-3 pt-2">
                              <span className="block truncate text-[13.5px] font-medium text-ink" title={t.name}>
                                {t.name}
                              </span>
                              <span className="block text-caption text-ink-3">
                                {t.shots} shots · {t.durationS.toFixed(0)}s
                              </span>
                            </span>
                          </Card>
                        ))}
                      </div>
                    ) : (
                      <Empty action={<Button href="/templates">Open Templates</Button>}>No templates yet — save one from a finished clone.</Empty>
                    )}
                  </Block>
                )}
                {source === 'reference' && (
                  <Block title="Format">
                    <Segmented value={aspect} onChange={setAspect} options={['9:16', '1:1', '16:9']} />
                  </Block>
                )}
                {source === 'template' && template && (
                  <p className="text-[13.5px] text-ink-3">
                    Format: <b className="font-medium text-ink-2">{template.aspectRatio ?? '9:16'}</b> — a template&apos;s shots are copies of its
                    reference&apos;s frames, so it keeps their format.
                  </p>
                )}
                {source === 'template' && template && (
                  // One template for a list of products at once (lib/social/batch.ts).
                  <Link
                    href={`/create/batch?template=${template.id}`}
                    className="inline-flex items-center gap-1 text-[14px] font-medium text-accent hover:underline"
                  >
                    Make it for many products at once (batch) →
                  </Link>
                )}
              </div>
            )}

            {/* ── 2. Product ── */}
            {step === 2 && (
              <div className="space-y-5">
                {reading === 'busy' && (
                  <Notice tone="info">Reading the product&apos;s page: its name, facts and photos fill in here in a few seconds.</Notice>
                )}
                {reading && reading !== 'busy' && (
                  <Notice tone="warn" title="The product's page could not be read">
                    {reading} Fill it in here instead.
                  </Notice>
                )}
                <Block title="Product name">
                  <Input value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="Custom Hockey Jersey" />
                </Block>
                <Block title="Product photos" hint="Front, back and close-ups of every mark. Each shot is drawn from the photo of the side it shows.">
                  <div className="flex flex-wrap gap-2">
                    {photoUrls.map((u, i) => (
                      <span key={u} className="relative" title={typeof photos[i] === 'string' ? `${u} — downloaded when the analysis starts` : undefined}>
                        {noPreview.has(u) ? (
                          <span className="grid size-24 place-items-center rounded-control border border-line bg-subtle px-1 text-center text-caption text-ink-3">
                            No preview
                          </span>
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={u}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="size-24 rounded-control border border-line bg-subtle object-cover"
                            onError={() => setNoPreview((cur) => new Set(cur).add(u))}
                          />
                        )}
                        {typeof photos[i] === 'string' && (
                          <span className="absolute bottom-1 left-1 rounded bg-ink/75 px-1.5 py-0.5 text-caption font-medium text-white">link</span>
                        )}
                        <button
                          onClick={() => setPhotos((p) => p.filter((_, k) => k !== i))}
                          aria-label="Remove photo"
                          title="Remove photo"
                          className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-ink/75 text-[13px] text-white hover:bg-ink"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    <label className="grid size-24 cursor-pointer place-items-center rounded-control border border-dashed border-line-strong text-[13px] text-ink-3 hover:border-ink-4 hover:text-ink-2">
                      + Add
                      <input
                        type="file"
                        multiple
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => setPhotos((p) => [...p, ...Array.from(e.target.files ?? [])].slice(0, 10))}
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={photoLink}
                      onChange={(e) => {
                        setPhotoLink(e.target.value);
                        setPhotoLinkError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addPhotoLinks();
                        }
                      }}
                      placeholder="…or paste image links (https://…), several at once"
                      className="min-w-0 flex-1"
                      aria-label="Image links"
                    />
                    <Button variant="secondary" disabled={!photoLink.trim() || photos.length >= 10} onClick={addPhotoLinks}>
                      Add links
                    </Button>
                  </div>
                  {photoLinkError && <p className="mt-1.5 text-[13.5px] text-danger">{photoLinkError}</p>}
                  <p className="mt-1.5 text-caption text-ink-3">
                    Links are downloaded when you go on (PNG, JPEG or WebP, up to 15MB each). At most 10 photos in all.
                  </p>
                </Block>
                <Block
                  title="Product facts"
                  hint="What is true of the product, one per line — material, fit and length, every mark and where it sits, and what it does NOT have. The words, the frames and every check follow these."
                >
                  <Textarea
                    rows={6}
                    value={facts}
                    onChange={(e) => setFacts(e.target.value)}
                    placeholder={'100% polyester, smooth matte knit\nOversized; hem at the hip, never to the knee\nNo pockets'}
                  />
                  {factsWere !== null && facts.trim() !== factsWere.trim() && (
                    <label className="mt-1.5 flex items-center gap-1.5 text-caption text-ink-2">
                      <input type="checkbox" className="accent-[var(--color-accent)]" checked={keepFacts} onChange={(e) => setKeepFacts(e.target.checked)} />
                      Also for this product&apos;s next videos
                    </label>
                  )}
                </Block>
                <div className="grid gap-4 md:grid-cols-2">
                  <Block title="Angle / brief">
                    <Textarea rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="Who it is for, the angle, props to swap…" />
                  </Block>
                  <Block title="Talent" hint="Who stands in for the reference's person — never their likeness.">
                    <Textarea rows={4} value={talent} onChange={(e) => setTalent(e.target.value)} placeholder="A woman about 24, long copper-red hair…" />
                  </Block>
                </div>
                {project ? <ProjectChannelsField projectId={project.id} disabled={locked} /> : <ChannelsField value={channelIds} onChange={setChannelIds} />}
              </div>
            )}

            {/* ── 3. Shot plan ── */}
            {step === 3 && project && (
              <div>
                {working ? (
                  <Working status={project.status} />
                ) : project.status === 'failed' ? (
                  <Notice
                    tone="danger"
                    title="The analysis failed."
                    action={
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => void fetch(`/api/social/${project.id}/analyze`, { method: 'POST' }).then(() => setWake((w) => w + 1))}
                      >
                        Try again
                      </Button>
                    }
                  >
                    <span className="break-words">{project.error}</span>
                  </Notice>
                ) : (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <p className="min-w-0 text-[13.5px] text-ink-2">
                        <b className="font-medium text-ink">
                          {kept.length} of {project.plan?.shots.length ?? 0} shots kept
                        </b>{' '}
                        · each copied from the reference, with your product in it
                      </p>
                      <Link href={`/social/${project.id}`} className="shrink-0 text-[13.5px] font-medium text-accent hover:underline">
                        Edit shots in detail →
                      </Link>
                    </div>
                    <ul className="space-y-2">
                      {(project.plan?.shots ?? []).map((s) => {
                        const d = shots.find((x) => x.index === s.refIndex);
                        const info = project.analysis?.shots.find((x) => x.index === s.refIndex);
                        const off = skipped.has(s.refIndex);
                        return (
                          <li
                            key={s.refIndex}
                            className={cx('flex gap-3 rounded-control border border-line p-2.5 transition-opacity', off && 'bg-subtle opacity-50')}
                          >
                            {d && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={d.keyframeUrl} alt="" className="h-28 w-[63px] shrink-0 rounded-md bg-ink object-cover" />
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="text-caption font-medium text-ink-3">
                                Shot {s.refIndex + 1}
                                {d ? ` · ${(d.endS - d.startS).toFixed(1)}s` : ''}
                                {s.hasPerson ? ' · person → your talent' : ''}
                                {off ? ' · skipped' : ''}
                              </p>
                              <p className="mt-0.5 line-clamp-2 break-words text-[13.5px] leading-snug text-ink-2" title={info?.subject}>
                                <span className="text-ink-3">Reference: </span>
                                {info?.subject}
                              </p>
                              <p className="mt-1 line-clamp-2 break-words text-[13.5px] leading-snug text-ink" title={s.motionPrompt}>
                                <span className="text-ink-3">Ours: </span>
                                {s.motionPrompt}
                              </p>
                              {s.overlayText && effText === 'onscreen' && (
                                <p className="mt-1.5 flex min-w-0 items-start gap-1.5 text-[13px] text-ink-2">
                                  <Badge className="shrink-0">Text</Badge>
                                  <span className="min-w-0 break-words">{s.overlayText}</span>
                                </p>
                              )}
                            </div>
                            {!locked && (
                              <Button
                                size="sm"
                                variant={off ? 'secondary' : 'ghost'}
                                className="shrink-0 self-start"
                                onClick={() => void patch({ skipped: off ? [...skipped].filter((x) => x !== s.refIndex) : [...skipped, s.refIndex] })}
                              >
                                {off ? 'Keep' : 'Skip'}
                              </Button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            )}

            {/* ── 4. Voice & words ── */}
            {step === 4 && (
              <div className="space-y-6">
                {project && working ? (
                  <Working status={project.status} />
                ) : (
                  <>
                    {project && (
                      <Block title="Sound">
                        <Segmented
                          value={project.audioSource}
                          onChange={(v) =>
                            void patch({
                              audioSource: v,
                              ...(v !== 'voice' && effText === 'captions' ? { textMode: 'onscreen' } : {}),
                              // An AI voice wanted while the voice is None: the kind's voice (changeable below).
                              ...(v === 'voice' && isNoVoice(effVoice) ? { voiceId: KIND_DEFAULTS[kind].voice } : {}),
                            })
                          }
                          options={['voice', 'reference', 'music', 'none']}
                          disabled={{ voice: !project.voiceLines, music: !project.musicUrl }}
                          labels={{ voice: 'New words + AI voice', reference: "Reference's sound", music: 'My music', none: 'Silent' }}
                        />
                        {/* Why a sound cannot be picked, on the page (a greyed button alone said nothing). */}
                        {!project.voiceLines && (
                          <p className="mt-2 text-[13.5px] text-ink-3">
                            &quot;New words + AI voice&quot; needs our own lines, rewritten from what the reference says.{' '}
                            {!project.referenceTranscript
                              ? 'Write down what it says first (below).'
                              : !speech
                                ? 'This reference has no voiceover to rewrite — keep its sound, add your music, or go silent.'
                                : isSong(project.referenceTranscript.text)
                                  ? 'It is a song (lyrics, not lines), so its music stays and nothing is read over it.'
                                  : 'Our lines could not be written yet. Reload the page in a moment, or pick another sound.'}
                          </p>
                        )}
                        {!project.musicUrl && <p className="mt-1 text-[13.5px] text-ink-3">&quot;My music&quot;: add a track under Music first.</p>}
                        {speech && project.audioSource === 'reference' && (
                          <Notice tone="warn" className="mt-2">
                            The reference&apos;s voice talks about its own product. Pick &quot;New words + AI voice&quot; to use our lines.
                          </Notice>
                        )}
                        {!project.referenceTranscript && (
                          <p className="mt-2 text-[13.5px] text-ink-3">
                            What the reference says has not been written down.{' '}
                            <button
                              disabled={Boolean(busy)}
                              onClick={() => void voiceAction('transcribe')}
                              className="font-medium text-accent hover:underline disabled:opacity-45"
                            >
                              {busy === 'transcribe' ? 'Listening…' : 'Write it down'}
                            </button>
                          </p>
                        )}
                        {project.referenceTranscript && !speech && (
                          <p className="mt-2 text-[13.5px] text-ink-3">The reference has no voiceover — music or ambience only.</p>
                        )}
                      </Block>
                    )}
                    {project && (
                      <MusicBed
                        projectId={project.id}
                        musicUrl={project.musicUrl}
                        volume={project.musicVolume}
                        audioSource={project.audioSource}
                        locked={locked}
                        onChange={setProject}
                      />
                    )}
                    {(!project || project.audioSource === 'voice' || Boolean(project.voiceLines)) && (
                      <Block
                        title="Voice"
                        hint={`None: no AI voice reads the lines. ${kind === 'vsl' ? 'Narrators first for a VSL.' : 'Creator voices first for Social and UGC.'}`}
                      >
                        <VoiceGrid
                          value={effVoice}
                          disabled={locked}
                          allowNone
                          creatorsFirst={kind !== 'vsl'}
                          onChange={(id) => {
                            if (!project) {
                              setVoiceId(id);
                              if (isNoVoice(id) && textMode === 'captions') setTextMode('onscreen');
                              return;
                            }
                            // None: nothing is read (silent, or your music); a voice: our lines are read by it.
                            const none = isNoVoice(id);
                            void patch({
                              voiceId: id,
                              ...(none && project.audioSource === 'voice' ? { audioSource: project.musicUrl ? 'music' : 'none' } : {}),
                              ...(none && effText === 'captions' ? { textMode: 'onscreen' } : {}),
                              ...(!none && project.voiceLines && project.audioSource !== 'voice' ? { audioSource: 'voice' } : {}),
                            });
                          }}
                        />
                      </Block>
                    )}
                    {project?.voiceLines && project.audioSource === 'voice' && (
                      <Block
                        title="What it says"
                        hint="Left: the reference, where it says it. Right: ours, in the same place — rewritten from your product facts. Edit freely; nothing is read until you listen or create."
                        right={
                          <span className="flex shrink-0 flex-wrap gap-2">
                            <Button size="sm" variant="primary" disabled={Boolean(busy)} onClick={() => void voiceAction('listen')}>
                              {busy === 'listen' ? 'Reading…' : '▶ Listen'}
                            </Button>
                            {!locked && (
                              <Button
                                size="sm"
                                disabled={Boolean(busy)}
                                onClick={() =>
                                  void confirmDialog({
                                    title: 'Rewrite every line?',
                                    message: 'Every line is rewritten from the reference for your product. Your edits are replaced.',
                                    confirmLabel: 'Rewrite',
                                  }).then((ok) => {
                                    if (ok) void voiceAction('rewrite');
                                  })
                                }
                              >
                                {busy === 'rewrite' ? 'Rewriting…' : '✦ Rewrite'}
                              </Button>
                            )}
                          </span>
                        }
                      >
                        {listenUrl && <audio src={listenUrl} controls autoPlay className="mb-3 h-10 w-full" />}
                        <VoiceLinesEditor
                          lines={project.voiceLines}
                          disabled={locked}
                          onSave={(index, text) => void patch({ voiceLines: [{ index, text }] })}
                        />
                      </Block>
                    )}
                    {source === 'template' && !project && (
                      <p className="text-[13.5px] text-ink-3">
                        The template&apos;s words are rewritten for your product when it is created; edit them on the run page afterwards.
                      </p>
                    )}
                    <Block title="Words on screen">
                      <Segmented
                        value={effText}
                        onChange={(v) => (project ? void patch({ textMode: v }) : setTextMode(v as TextMode))}
                        options={['onscreen', 'captions', 'none']}
                        labels={{ onscreen: "The reference's on-screen text", captions: 'Captions following the voice', none: 'None' }}
                        disabled={{ captions: isNoVoice(effVoice) || Boolean(project && project.audioSource !== 'voice') }}
                      />
                      {(isNoVoice(effVoice) || (project && project.audioSource !== 'voice')) && (
                        <p className="mt-2 text-[13.5px] text-ink-3">
                          Captions follow the AI voice word by word —{' '}
                          {isNoVoice(effVoice) ? 'pick a voice above to have them.' : <>pick &quot;New words + AI voice&quot; to have them.</>}
                        </p>
                      )}
                    </Block>
                  </>
                )}
              </div>
            )}

            {/* ── 5. Look & create ── */}
            {step === 5 && (
              <div className="space-y-6">
                {project && !fromTemplate && aiShots > 0 && (
                  <Block
                    title="Visual style"
                    hint={`Applies to the AI-drawn scenes only (${aiShots} of ${kept.length} shots) — copied shots keep the reference's look.`}
                  >
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                      {[...STYLES.filter((s) => s.id === project.styleId), ...STYLES.filter((s) => s.id !== project.styleId)].slice(0, 12).map((s) => (
                        <button
                          key={s.id}
                          disabled={locked}
                          onClick={() => void patch({ styleId: s.id })}
                          aria-pressed={project.styleId === s.id}
                          title={s.name}
                          className={cx(
                            'min-w-0 overflow-hidden rounded-control border text-left transition',
                            project.styleId === s.id ? 'border-accent ring-2 ring-focus' : 'border-line hover:border-line-strong',
                          )}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/styles/preview/${anchorName(s.id, 'character')}`} alt="" className="aspect-square w-full bg-subtle object-cover" />
                          <span className="block truncate px-2 py-1.5 text-caption font-medium text-ink-2" title={s.name}>
                            {s.name}
                          </span>
                        </button>
                      ))}
                    </div>
                  </Block>
                )}
                {project && !locked && <ProjectChannelsField projectId={project.id} />}
                {!locked && (
                  <div className="grid gap-x-4 md:grid-cols-2">
                    <ModelPicker variant="dropdown" title="Image model" name="image-model" options={models.image} value={imageModel} onChange={setImageModel} />
                    <ModelPicker variant="dropdown" title="Video model" name="video-model" options={models.video} value={videoModel} onChange={setVideoModel} />
                  </div>
                )}
                {estimate && (
                  <Block
                    title="Estimate"
                    hint="The figure the run holds — at API list prices. The frames are drawn first and wait for your review; the clips are made only after you approve them. On a connected plan (Flow, ChatGPT) the plan's own credits are used instead. The run page shows what it actually cost."
                  >
                    <table className="w-full table-fixed text-[13.5px]">
                      <tbody className="divide-y divide-line">
                        {estimate.lines.map((l) => (
                          <Row key={l.key} label={l.label === 'Videos' ? 'Clips' : l.label} detail={l.detail} value={`${l.credits.toFixed(2)}`} />
                        ))}
                        <Row label="Total" detail="" value={`${estimate.total.toFixed(2)}`} strong />
                      </tbody>
                    </table>
                  </Block>
                )}
                {source === 'template' && !project && template && (
                  <p className="break-words text-[13.5px] text-ink-2">
                    From the template <b className="font-medium text-ink">{template.name}</b>: {template.shots} shots, its style and its QC notes. The frames
                    wait for your review.
                  </p>
                )}
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              {step > 1 ? (
                <Button
                  variant="ghost"
                  disabled={Boolean(project) && step === 3}
                  onClick={() => setStep((s) => (source === 'template' && s === 4 ? 2 : s - 1))}
                >
                  ← Back
                </Button>
              ) : (
                <span />
              )}
              {locked ? (
                <Button size="lg" variant="primary" href={`/runs/${project!.runId}`}>
                  Open the run →
                </Button>
              ) : step < 5 ? (
                <Button
                  size="lg"
                  variant="primary"
                  disabled={
                    Boolean(busy) ||
                    (step === 1 && !canNext1) ||
                    (step === 2 && !canNext2) ||
                    (step >= 3 && working) ||
                    (step === 3 && project?.status === 'failed')
                  }
                  onClick={next}
                >
                  {busy === 'analyse'
                    ? 'Uploading…'
                    : step === 1 && source === 'script'
                      ? 'Open the script wizard →'
                      : step === 2 && source === 'reference' && !project
                        ? 'Analyse the video →'
                        : 'Next →'}
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="accent"
                  disabled={Boolean(busy) || working || (project ? kept.length === 0 : !templateId)}
                  onClick={() => void (project ? create() : createFromTemplate())}
                >
                  {busy === 'create' ? 'Creating…' : '✦ Create video (review frames first)'}
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* ── Summary, on every step ── */}
        <aside className="grid items-start gap-4 rounded-card border border-line bg-surface p-4 shadow-card sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)] xl:sticky xl:top-6 xl:block xl:space-y-4">
          {project?.referenceVideoUrl || localVideo || template?.previewUrl ? (
            <video
              src={project?.referenceVideoUrl || localVideo || template?.previewUrl || undefined}
              controls
              muted
              className="mx-auto aspect-[9/16] max-h-[360px] w-full rounded-control bg-ink object-contain xl:max-h-[420px]"
            />
          ) : (
            <div className="rounded-control bg-subtle p-4">
              <p className="text-[13.5px] font-medium text-ink">{source === 'script' ? 'Script only — no reference' : 'How it works'}</p>
              {source !== 'script' && (
                <ol className="mt-2 space-y-1.5 text-[13px] text-ink-2">
                  <li>1 · Give a proven video and your product.</li>
                  <li>2 · Its shots and words are remade for you.</li>
                  <li>3 · You review the frames, then the clips are made.</li>
                </ol>
              )}
            </div>
          )}
          <div className="min-w-0 space-y-4">
            <p className="text-caption font-semibold uppercase tracking-[0.06em] text-ink-3">Summary</p>
            <dl className="-mt-2 space-y-2 text-[13.5px]">
              <Fact
                k="Kind"
                v={`${AD_KIND_OPTIONS.find((k) => k.id === kind)?.label} · ${project?.aspectRatio ?? (source === 'template' ? (template?.aspectRatio ?? '9:16') : aspect)}`}
              />
              <Fact k="Product" v={project?.productName ?? (productName || '—')} />
              <Fact
                k="Shots"
                v={
                  project?.plan ? `${kept.length} · ${keptS.toFixed(1)}s` : template ? `${template.shots} · ${template.durationS.toFixed(0)}s` : '—'
                }
              />
              <Fact
                k="Sound"
                v={
                  // A reference not analysed yet: its sound is chosen from what it says, after the analysis.
                  !project && source === 'reference'
                    ? 'Set after the analysis'
                    : (!project || project.audioSource === 'voice'
                    ? isNoVoice(effVoice)
                      ? 'No voice'
                      : `New words · ${voice?.name ?? ''}`
                    : project.audioSource === 'reference'
                      ? "Reference's"
                      : project.audioSource === 'music'
                        ? 'My music'
                        : 'Silent') + (project?.musicUrl && project.audioSource !== 'music' ? ' + music' : '')
                }
              />
              <Fact k="On screen" v={!project && source === 'reference' ? 'Set after the analysis' : effText === 'onscreen' ? 'On-screen text' : effText === 'captions' ? 'Captions' : 'None'} />
              {project && <Fact k="Style" v={STYLES.find((s) => s.id === project.styleId)?.name ?? project.styleId} />}
            </dl>
            {estimate && (
              <div className="rounded-control bg-subtle px-3.5 py-3">
                <p className="text-caption text-ink-3">Estimate</p>
                <p className="text-[22px] font-semibold tabular-nums text-ink">${estimate.total.toFixed(2)}</p>
                <p className="text-caption text-ink-3">Frames and clips · the clips only after you approve the frames</p>
              </div>
            )}
          </div>
        </aside>
      </div>
    </PageShell>
  );
}

/** The title of a "Start from" card, with a line icon (same family as the sidebar). */
function SourceTitle({ icon, children }: { icon: 'video' | 'template' | 'script'; children: React.ReactNode }) {
  const paths = {
    video: (
      <>
        <path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5" />
        <rect x="2" y="6" width="14" height="12" rx="2" />
      </>
    ),
    template: (
      <>
        <rect x="3" y="3" width="18" height="7" rx="1" />
        <rect x="3" y="14" width="9" height="7" rx="1" />
        <rect x="16" y="14" width="5" height="7" rx="1" />
      </>
    ),
    script: (
      <>
        <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" />
        <path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />
      </>
    ),
  }[icon];
  return (
    <span className="flex min-w-0 items-start gap-2 text-[15px] font-semibold leading-snug text-ink">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className="mt-0.5 shrink-0 text-ink-2"
      >
        {paths}
      </svg>
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

/**
 * Music for the video: under the AI voice it plays as a bed, quieter while the
 * voice speaks; with "My music" chosen as the sound it is the whole sound.
 * Locked once the video is created (the editor's Music tab changes it then).
 */
function MusicBed(props: {
  projectId: string;
  musicUrl: string | null;
  volume: number | null;
  audioSource: Sound;
  locked: boolean;
  onChange: (p: Project) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [level, setLevel] = useState(Math.round((props.volume ?? 0.2) * 100));
  const bed = props.audioSource !== 'music';

  async function upload(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    setBusy(true);
    setErr(null);
    const form = new FormData();
    form.append('music', f);
    form.append('as', props.audioSource === 'voice' ? 'bed' : 'only');
    form.append('volume', String(level / 100));
    const res = await fetch(`/api/social/${props.projectId}/music`, { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setErr(j.error ?? 'Upload failed.');
    else props.onChange(j.project);
  }
  async function saveLevel() {
    const res = await fetch(`/api/social/${props.projectId}/music`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ volume: level / 100 }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok && j.project) props.onChange(j.project);
  }
  async function remove() {
    setBusy(true);
    const res = await fetch(`/api/social/${props.projectId}/music`, { method: 'DELETE' }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      const p = await fetch(`/api/social/${props.projectId}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (p?.project) props.onChange(p.project);
    }
  }

  return (
    <Block
      title="Music"
      hint={
        bed
          ? 'A track under the voice, quieter while it speaks. Use music you have the rights to — never the reference video’s.'
          : 'The track is the whole sound of the video.'
      }
    >
      {props.musicUrl ? (
        <div className="space-y-3">
          <audio src={props.musicUrl} controls className="h-10 w-full" />
          {bed && (
            // Saved when the handle is let go (or a key released), not on every step.
            <div onPointerUp={() => void saveLevel()} onKeyUp={() => void saveLevel()}>
              <Slider
                label="Level under the voice"
                value={level}
                min={0}
                max={100}
                step={5}
                disabled={props.locked}
                onChange={setLevel}
                format={(v) => `${v}%`}
              />
            </div>
          )}
          {!props.locked && (
            <div className="flex flex-wrap gap-2">
              <label className={buttonClass('secondary', 'sm')}>
                Replace
                <input
                  type="file"
                  accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac"
                  className="hidden"
                  onChange={(e) => void upload(e.target.files)}
                />
              </label>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()}>
                Remove
              </Button>
            </div>
          )}
        </div>
      ) : props.locked ? (
        <p className="text-[13.5px] text-ink-3">No music. Add it in the editor&apos;s Music tab.</p>
      ) : (
        <label className={buttonClass('secondary', 'md', 'border-dashed')}>
          {busy ? 'Uploading…' : '+ Add music'}
          <input type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac" className="hidden" onChange={(e) => void upload(e.target.files)} />
        </label>
      )}
      {err && <p className="mt-1.5 text-[13.5px] text-danger">{err}</p>}
    </Block>
  );
}

function Working({ status }: { status: string }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-control border border-accent-line bg-accent-soft px-4 py-3 text-[14px] text-ink">
      <Spinner className="shrink-0 text-accent" />
      {status === 'downloading'
        ? 'Downloading the reference video…'
        : status === 'analyzing'
          ? 'Cutting the reference into shots and reading them… (1–3 min)'
          : status === 'adapting'
            ? 'Adapting the template to your product…'
            : 'Planning the rebuild, then rewriting what the reference says for your product…'}
    </div>
  );
}

function Block(props: { title: string; hint?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-[15px] font-semibold text-ink">{props.title}</p>
          {props.hint && <p className="mt-0.5 text-[13px] leading-snug text-ink-3">{props.hint}</p>}
        </div>
        {props.right}
      </div>
      {props.children}
    </div>
  );
}

/** A choice card: accent border, tint and a check when picked. */
function Card(props: { selected: boolean; onClick: () => void; children: React.ReactNode; padded?: boolean }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      onClick={props.onClick}
      className={cx(
        'relative flex h-full min-w-0 flex-col items-start rounded-control border text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus',
        props.padded === false ? '' : 'p-3.5 pr-9',
        props.selected ? 'border-accent bg-accent-soft/40 ring-2 ring-focus' : 'border-line hover:border-line-strong hover:bg-subtle',
      )}
    >
      {props.selected && (
        <span className="absolute right-2.5 top-2.5 z-10 grid size-5 place-items-center rounded-full bg-accent text-[12px] text-white" aria-hidden>
          ✓
        </span>
      )}
      {props.children}
    </button>
  );
}

function Segmented(props: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  labels?: Record<string, string>;
  disabled?: Record<string, boolean>;
}) {
  return (
    <div role="radiogroup" className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-subtle p-1">
      {props.options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={props.value === o}
          disabled={props.disabled?.[o]}
          onClick={() => props.onChange(o)}
          className={cx(
            'min-h-8 rounded-lg px-3.5 py-1.5 text-[13.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
            props.value === o ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
          )}
        >
          {props.labels?.[o] ?? o}
        </button>
      ))}
    </div>
  );
}

function Row(props: { label: string; detail: string; value: string; strong?: boolean }) {
  return (
    <tr className={props.strong ? 'font-semibold text-ink' : 'text-ink-2'}>
      <td className="w-[28%] py-2 pr-2 align-top">{props.label}</td>
      <td className="break-words py-2 pr-2 align-top text-ink-3">{props.detail}</td>
      <td className="w-20 py-2 text-right align-top tabular-nums">{props.value}</td>
    </tr>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex min-w-0 justify-between gap-3">
      <dt className="shrink-0 text-ink-3">{k}</dt>
      <dd className="min-w-0 truncate text-right font-medium text-ink" title={v}>
        {v}
      </dd>
    </div>
  );
}
