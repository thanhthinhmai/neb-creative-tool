'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RUN_STAGES, type RunStage, type StageProgress } from '@/lib/domain/types';
import { costLabel, estimateFrameRedraw, estimateVideos, type PriceSheet } from '@/lib/domain/pricing';
import { motionWarnings } from '@/lib/domain/motion';
import { imageModelLabel, pickerModelLabel, videoModelLabel } from '@/lib/domain/modelLabel';
import { VendorErrorNote } from './VendorErrorNote';
import { FrameQcNote, ModelChoice, QcNote, withPick, type ModelPick } from './QcNote';
import { RunChannels } from './channels/PublishedOn';
import type { ClipQc, ClipVersion, FrameQc, FrameVersion, PromptSuggestion } from '@/lib/social/clipQcTypes';
import type { ClipPost } from '@/lib/social/templateTypes';
import { FrameHistory } from './FrameHistory';
import { ClipTools } from './ClipTools';
import { VideoModelSwitch } from './VideoModelSwitch';
import { useModelOptions, type ModelOption } from './ModelPicker';
import { AutoFixNote, QcRoundsPanel, RepeatedFailure, ShotCostChip, VeoRiskNote } from './ShotCost';
import type { QcRounds } from '@/lib/social/clipQcTypes';
import type { ShotCost } from '@/lib/queue/shotCosts';
import { QcNotesPanel } from './QcNotesPanel';
import { RunMetricsPanel } from './RunMetricsPanel';
import { ScriptVoicePanel } from './ScriptVoicePanel';
import { SaveTemplateButton } from './templates/SaveTemplateButton';
import { ExportsButton } from './editor/ExportsPanel';
import { CompareButton } from './social/CompareVideo';
import type { CompareData } from '@/lib/social/compare';
import { HookVariantsButton, VariantSwitch } from './social/HookVariants';
import { Badge, Button, buttonClass, Card, Field, IconButton, Menu, Notice, PageHeader, SectionHeader, Spinner, Textarea, confirmDialog, toast } from '@/components/ui';

const STAGE_LABEL: Record<RunStage, string> = {
  voiceover: 'Voiceover',
  planning: 'Planning',
  images: 'Images',
  videos: 'Videos',
  building_editor: 'Building Editor',
  opening_editor: 'Opening Editor',
};

/** What each stage does — shown under its name, so the pipeline explains itself. */
const STAGE_HINT: Record<RunStage, string> = {
  voiceover: 'Reads the script aloud. Its word timings set every cut and caption.',
  planning: 'Splits the read into shots and writes a picture + motion prompt for each.',
  images: 'Draws one starter frame per shot (the pack shot uses your product photo).',
  videos: 'Animates each frame into a clip, trimmed to its line of the voiceover.',
  building_editor: 'Assembles clips, voiceover and captions into an editable timeline.',
  opening_editor: 'The ad is ready to review, fix and export.',
};

/** Stages that fan out over segments show submitted/ready counters. */
const FAN_OUT: RunStage[] = ['images', 'videos'];

const REVIEW = new Set(['awaiting_frame_review', 'awaiting_prompt_review']);
const TERMINAL = new Set(['ready', 'failed', 'cancelled', ...REVIEW]);
const BUSY = new Set(['queued', 'frame_working', 'video_working']);
const REVIEW_STATES = new Set(['awaiting_frame_review', 'awaiting_prompt_review']);
/** The auto-fix state says working, and said it lately (a crashed one left "working" behind must not lock the review for ever). */
function autoFixWorking(rounds: { autoFix?: { state: string; at: string } | null } | null | undefined): boolean {
  const a = rounds?.autoFix;
  return a?.state === 'working' && Date.now() - new Date(a.at).getTime() < AUTO_FIX_STALE_MS;
}
const AUTO_FIX_STALE_MS = 30 * 60_000;

interface Segment {
  id: string;
  index: number;
  key: string;
  role: string;
  shotType: string;
  startS: number;
  endS: number;
  text: string;
  styleId: string;
  state: string;
  characterKey: string | null;
  continuityRef: string | null;
  productInShot: boolean;
  productHero: boolean;
  mediaSource: 'generated' | 'reference';
  needsEndFrame: boolean;
  /** Social: a copied reference shot, drawn by the dearer edit model. */
  sceneUrl?: string | null;
  /** The reference's last moment of the shot, which the end frame copies. */
  sceneEndUrl?: string | null;
  /** The shot filmed in the same place, whose frame this one's backdrop matches when drawn. */
  setRef?: string | null;
  genLength: number;
  frameSubject: string;
  animationSubject: string;
  framePrompt: string;
  animationPrompt: string;
  frameUrl: string | null;
  endFrameUrl: string | null;
  videoUrl: string | null;
  error: string | null;
  qc?: ClipQc | null;
  frameQc?: FrameQc | null;
  frameHistory?: FrameVersion[] | null;
  rawVideoUrl?: string | null;
  videoHistory?: ClipVersion[] | null;
  post?: ClipPost | null;
  generatedSeconds?: number | null;
  endFramePrompt?: string | null;
  /** Social: a planned shot fitted to the reference's timing. */
  fitToShot?: boolean;
}

interface RunPayload {
  run: {
    id: string;
    name: string;
    status: string;
    mode: string;
    imageProvider: string | null;
    imageModel: string | null;
    videoProvider: string | null;
    videoModel: string | null;
    error: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    stages: Partial<Record<RunStage, StageProgress>>;
    script: string;
    voiceId: string;
    speed: number;
    audioUrl: string | null;
    audioSeconds: number | null;
    soundTranscript: { text: string; words: { word: string; start: number; end: number }[]; at: string } | null;
    voiceLines: { start: number; end: number; ref: string; text: string }[] | null;
    voiceLinesVoiceId: string | null;
    /** What the run was quoted at creation, and what it has actually cost (same units). */
    estimate?: { total: number } | null;
    actualUsd?: number | null;
    /** Whole-run QC rounds and the auto-fix state. */
    qcRounds?: QcRounds | null;
  };
  segments: Segment[];
  prices: PriceSheet;
  /** Per shot: what it has cost and whether it keeps failing the same way. */
  costs?: Record<string, ShotCost>;
  /** A Social clone or a script ad, and where "Back" goes. */
  home?: { kind: 'social' | 'vsl'; href: string };
  /** Finished videos made from a reference: the two, to play side by side. */
  compare?: CompareData | null;
}

export function RunProgress({ runId }: { runId: string }) {
  const [data, setData] = useState<RunPayload | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Bumped after any action, to restart polling that stopped at a checkpoint.
  const [wake, setWake] = useState(0);
  const [approving, setApproving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const [fixAction, setFixAction] = useState<'stopping' | 'resuming' | null>(null);
  // The pipeline steps: open while it runs, folded to one line once ready (null = follow that rule).
  const [showSteps, setShowSteps] = useState<boolean | null>(null);
  // The models a shot's next try can switch to (the "with" select on a failed check), loaded once.
  const models = useModelOptions();
  // A notice when the run reaches a point that needs you (or is done) while the page is open.
  const [notice, setNotice] = useState<{ kind: 'frames' | 'ready' | 'failed'; text: string } | null>(null);
  const lastStatus = useRef<string | null>(null);
  // Read once on the client (the page shows "Loading…" until data arrives, so nothing here is server-rendered).
  const [canNotify, setCanNotify] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );

  // Tell the user when the run reaches a status worth knowing — on the page,
  // in the tab title, and (if they allowed it) as a browser notification.
  // Only a change seen while the page is open, never the status it opened on.
  const noticeFor = useCallback((status: string, runName: string) => {
    const before = lastStatus.current;
    lastStatus.current = status;
    if (!before || before === status) return;
    const n =
      status === 'awaiting_frame_review'
        ? { kind: 'frames' as const, text: 'The frames are ready for your review.' }
        : status === 'ready'
          ? { kind: 'ready' as const, text: 'The clips are made — open it in the editor.' }
          : status === 'failed'
            ? { kind: 'failed' as const, text: 'The run failed.' }
            : null;
    if (!n) return;
    setNotice(n);
    if (document.hidden) {
      document.title = `● ${document.title.replace(/^● /, '')}`;
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(runName || 'Video', { body: n.text });
        } catch {
          // some browsers only allow notifications from a service worker
        }
      }
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const res = await fetch(`/api/runs/${runId}`, { cache: 'no-store' });
        if (res.ok && alive) {
          const payload: RunPayload = await res.json();
          setData(payload);
          noticeFor(payload.run.status, payload.run.name);
          // Stop at a resting state — unless a frame is still being redrawn
          // at the review, or the auto-fix / autopilot is still at work (the QC
          // agent, approving the frames, the export): progress the page must keep showing.
          const busy = payload.segments.some((s) => BUSY.has(s.state)) || autoFixWorking(payload.run.qcRounds);
          // At the frame review the page keeps looking, slower: the auto-fix or the QC agent can
          // start redrawing a frame after the page last looked (it stopped, and showed the frames
          // as ready with Approve enabled while a redraw ran — the server then refused the approve).
          const reviewingNow = REVIEW_STATES.has(payload.run.status);
          if (TERMINAL.has(payload.run.status) && !busy && !reviewingNow) return;
          if (!busy && reviewingNow) {
            if (alive) timer = setTimeout(poll, 3000);
            return;
          }
        }
      } catch {
        // transient — keep polling
      }
      if (alive) timer = setTimeout(poll, 1000);
    }
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId, wake, noticeFor]);

  const refresh = useCallback(() => setWake((w) => w + 1), []);

  useEffect(() => {
    const clear = () => {
      if (!document.hidden) document.title = document.title.replace(/^● /, '');
    };
    document.addEventListener('visibilitychange', clear);
    return () => document.removeEventListener('visibilitychange', clear);
  }, []);

  // A clock for the elapsed time, ticking only while the run is under way.
  const ticking = Boolean(data?.run.startedAt && !data.run.finishedAt);
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  if (!data)
    return (
      <p className="flex items-center gap-2 text-body text-ink-3">
        <Spinner size={16} /> Loading…
      </p>
    );
  const { run, segments, prices } = data;
  const elapsed = run.startedAt
    ? Math.max(0, Math.floor(((run.finishedAt ? new Date(run.finishedAt).getTime() : now) - new Date(run.startedAt).getTime()) / 1000))
    : 0;
  const done = TERMINAL.has(run.status);
  const reviewing = REVIEW.has(run.status);
  const ready = run.status === 'ready';
  const anyBusy = segments.some((s) => BUSY.has(s.state));
  /** The auto-fix or the QC agent is at work on this run (it may queue redraws at any moment). */
  const fixing = autoFixWorking(run.qcRounds);
  // Runs that stopped after Planning (the checkpoint's old position) have no
  // frames yet. Their pause belongs on Images, and approving draws the frames
  // and stops again — it must not look like, or be, "make the videos".
  const planOnly = run.status === 'awaiting_prompt_review';
  const pausedStage: RunStage = planOnly ? 'images' : 'videos';
  const frameCost = segments.filter((s) => !s.frameUrl).reduce((n, s) => n + estimateFrameRedraw(s.needsEndFrame, prices, Boolean(s.sceneUrl)), 0);

  const videoCost = estimateVideos(
    segments.filter((s) => s.frameUrl && !s.videoUrl).map((s) => ({ genLength: s.genLength, generated: s.mediaSource !== 'reference' })),
    prices,
  );

  async function approve() {
    const flagged = segments.filter((s) => s.frameQc?.verdict === 'fail').map((s) => s.index + 1);
    if (
      flagged.length &&
      !(await confirmDialog({
        title: 'Approve frames with problems?',
        message: `The frame check found problems in shot ${flagged.join(', ')}. Videos made from these frames will carry them.`,
        confirmLabel: 'Approve anyway',
      }))
    ) {
      return;
    }
    setApproving(true);
    setActionError(null);
    const res = await fetch(`/api/runs/${runId}/approve`, { method: 'POST' });
    if (!res.ok) {
      const why = (await res.json().catch(() => ({}))).error ?? 'Could not approve.';
      setActionError(why);
      toast.error(why);
      setApproving(false);
      refresh();
      return;
    }
    setApproving(false);
    refresh();
  }

  // A failed or stopped run picks up where it was: what is made is kept, the
  // frames are reviewed again before any clip is paid for (never regenerated here).
  async function retry() {
    setRetrying(true);
    setActionError(null);
    setRetryNote(null);
    const res = await fetch(`/api/runs/${runId}/retry`, { method: 'POST' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setRetrying(false);
    if (!res?.ok) {
      setActionError(j.error ?? 'Could not retry.');
      return;
    }
    setRetryNote(j.note ?? null);
    setNotice(null);
    refresh();
  }

  async function stop() {
    if (
      reviewing &&
      !(await confirmDialog({
        title: 'Discard this run?',
        message: 'The frames drawn so far are kept in the log but no videos will be made.',
        confirmLabel: 'Discard',
        danger: true,
      }))
    )
      return;
    await fetch(`/api/runs/${runId}`, { method: 'DELETE' });
    refresh();
  }

  // Stop auto-fix: the run stays as it is now (lib/queue/autoFix.ts stopAutoFix); Resume lets it work again.
  async function stopAutoFix() {
    if (
      !(await confirmDialog({
        title: 'Stop the auto-fix?',
        message: 'The fixes it queued are cancelled (one not started yet is refunded) and the QC agent stops. Nothing more is fixed, approved or exported on its own until you resume it. What is made is kept.',
        confirmLabel: 'Stop auto-fix',
        danger: true,
      }))
    )
      return;
    setFixAction('stopping');
    setActionError(null);
    const res = await fetch(`/api/runs/${runId}/auto-fix`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setFixAction(null);
    if (!res?.ok) {
      const why = j.error ?? 'Could not stop the auto-fix.';
      setActionError(why);
      toast.error(why);
    } else toast.success(j.cancelled ? `Auto-fix stopped · ${j.cancelled} fix${j.cancelled === 1 ? '' : 'es'} cancelled` : 'Auto-fix stopped');
    refresh();
  }

  async function resumeAutoFix() {
    setFixAction('resuming');
    setActionError(null);
    const res = await fetch(`/api/runs/${runId}/auto-fix`, { method: 'POST' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setFixAction(null);
    if (!res?.ok) {
      const why = j.error ?? 'Could not resume the auto-fix.';
      setActionError(why);
      toast.error(why);
    }
    refresh();
  }
  const autoFix = run.qcRounds?.autoFix;
  const fixButton =
    autoFix?.state === 'working' ? (
      <Button variant="secondary" size="sm" className="mt-1" disabled={fixAction !== null} onClick={() => void stopAutoFix()}>
        {fixAction === 'stopping' ? 'Stopping…' : '■ Stop auto-fix'}
      </Button>
    ) : autoFix?.state === 'stopped' && autoFix.byUser ? (
      <Button variant="secondary" size="sm" className="mt-1" disabled={fixAction !== null} onClick={() => void resumeAutoFix()}>
        {fixAction === 'resuming' ? 'Resuming…' : '▶ Resume auto-fix'}
      </Button>
    ) : null;

  const imageModel = imageModelLabel(run);
  const videoModel = videoModelLabel(run);
  /** Which model each media stage uses, shown on its row. */
  const STAGE_MODEL: Partial<Record<RunStage, string | null>> = { images: imageModel, videos: videoModel };

  // What is happening right now, in words — "Creating your VSL" for twenty
  // minutes told nobody whether anything was still moving.
  const active = RUN_STAGES.find((st) => run.stages?.[st]?.state === 'working');
  const ap = active ? run.stages?.[active] : undefined;
  const count = ap?.submitted !== undefined ? ` · ${ap.ready ?? 0} of ${ap.submitted}` : '';
  const ACTIVE_LABEL: Record<RunStage, string> = {
    voiceover: 'Recording the voiceover…',
    planning: 'Planning the shots…',
    images: `Drawing frames${count}`,
    videos: `Making videos${count} clips`,
    building_editor: 'Building the editor…',
    opening_editor: 'Opening the editor…',
  };
  const running = !done;
  const social = data.home?.kind === 'social';
  // The project a reference-made run came from (its plan page is home): what a template is saved from.
  const projectOfRun = data.home?.href.match(/\/social\/([0-9a-f-]{36})/)?.[1] ?? null;
  const headline = ready
    ? social
      ? 'Clone ready'
      : 'VSL ready'
    : reviewing
      ? anyBusy
        ? 'Redrawing frames — review them when they are done'
        : fixing
          ? 'Checking the frames (auto-fix / QC agent)'
          : 'Frames ready for your review'
      : run.status === 'failed'
        ? 'Run failed'
        : run.status === 'cancelled'
          ? 'Run stopped'
          : active
            ? ACTIVE_LABEL[active]
            : run.status === 'queued' || run.status.startsWith('approved')
              ? 'Waiting for a worker to pick this up…'
              : social
                ? 'Creating your clone'
                : 'Creating your VSL';
  const subline =
    active === 'videos'
      ? 'Each clip takes 1–3 minutes at the vendor; they are made several at a time.'
      : active === 'images'
        ? 'A frame takes from a few seconds to about a minute, depending on the image model.'
        : null;

  const kindLabel = social ? 'Social · clone' : run.mode === 'review_prompts' ? 'Script ad · review frames first' : 'Script ad · full auto';
  const dot = ready ? 'bg-success' : reviewing ? 'bg-warn' : run.status === 'failed' ? 'bg-danger' : 'bg-ink-4';
  const editorReason = reviewing
    ? 'Approve the frames below first'
    : run.status === 'cancelled'
      ? 'This run was stopped'
      : run.status === 'failed'
        ? 'This run failed'
        : 'Opens when the videos are made';
  // A finished run's pipeline is history: one line, the steps behind "Show steps".
  const stepsOpen = showSteps ?? !ready;
  const shotCount = segments.length;

  return (
    <>
      <PageHeader
        back={{ href: data.home?.href ?? '/videos' }}
        eyebrow={kindLabel}
        title={<span className="break-words">{run.name}</span>}
        actions={
          <>
            {/* A video from a reference, finished: keep it as a template. */}
            {ready && social && projectOfRun && (
              <SaveTemplateButton projectId={projectOfRun} defaultName={run.name} className={buttonClass('secondary', 'md')} />
            )}
            {/* The frames drawn so far, as a ZIP (GET /api/runs/[id]/frames). */}
            {segments.some((x) => x.frameUrl && !x.frameUrl.startsWith('mock://')) && (
              <Menu
                label="Download frames"
                trigger={(p) => (
                  <Button variant="secondary" {...p}>
                    Download frames
                  </Button>
                )}
                items={[
                  { label: 'Start + end frames (ZIP)', onSelect: () => void (window.location.href = `/api/runs/${run.id}/frames`) },
                  { label: '…with every earlier drawing', onSelect: () => void (window.location.href = `/api/runs/${run.id}/frames?all=1`) },
                ]}
              />
            )}
            {data.compare && <CompareButton data={data.compare} editorHref={`/editor/${run.id}`} />}
            {/* The same video in other formats, every export kept. */}
            {ready && <ExportsButton runId={run.id} />}
            {/* A/B: other openings, every other shot reused. */}
            {social && (ready || reviewing) && <HookVariantsButton runId={run.id} />}
            {ready ? (
              <Button variant="primary" href={`/editor/${run.id}`}>
                Open in Editor
              </Button>
            ) : (
              // Disabled, with the reason ON the page — a tooltip-only reason
              // read as "the button does nothing".
              <span className="flex flex-col items-start sm:items-end">
                <Button variant="primary" disabled>
                  Open in Editor
                </Button>
                <span className="mt-1 text-caption text-ink-3">{editorReason}</span>
              </span>
            )}
          </>
        }
      />

      {(imageModel || videoModel) && (
        <div className="-mt-3 mb-5 flex flex-wrap items-center gap-1.5">
          {imageModel && <Badge>Images · {imageModel}</Badge>}
          {videoModel && <Badge>Video · {videoModel}</Badge>}
          {run.status !== 'failed' && run.status !== 'cancelled' && <VideoModelSwitch runId={run.id} value={run.videoProvider} onChanged={refresh} />}
        </div>
      )}

      {/* The channels it is meant for and where it went out (/channels), with Channels… to change them. */}
      <RunChannels runId={run.id} name={run.name} ready={run.status === 'ready'} />

      {/* Part of an A/B hook test: switch between its openings. */}
      {social && <VariantSwitch runId={run.id} />}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          {running || (reviewing && (anyBusy || fixing)) ? <Spinner size={16} className="text-accent" /> : <span className={`size-2.5 shrink-0 rounded-full ${dot}`} />}
          <div className="min-w-0 flex-1">
            <p className="text-subsection text-ink">{headline}</p>
            <p className="text-secondary text-ink-3">
              <span className="capitalize">{run.status.replace(/_/g, ' ')}</span>
              {shotCount > 0 && <> · {shotCount} shots</>}
              {run.audioSeconds ? <> · {run.audioSeconds.toFixed(1)}s</> : null} · <span className="tabular-nums">{formatElapsed(elapsed)}</span>
              {subline && <> · {subline}</>}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setShowSteps(!stepsOpen)} aria-expanded={stepsOpen}>
            {stepsOpen ? 'Hide steps' : 'Show steps'}
            <Chevron open={stepsOpen} />
          </Button>
        </div>

        {stepsOpen && (
          <div className="border-t border-line p-2">
            {RUN_STAGES.map((stage) => {
              const p = run.stages?.[stage];
              const state = p?.state ?? 'waiting';
              // A stopped or failed run leaves the step it was on marked working: it is not.
              const halted = state === 'working' && (run.status === 'cancelled' || run.status === 'failed');
              const working = state === 'working' && !halted;
              // The checkpoint sits between Images and Videos.
              const paused = reviewing && stage === pausedStage;
              return (
                <div key={stage}>
                  <div
                    className={`flex flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-control px-3 py-2.5 ${
                      working ? 'bg-accent-soft' : state === 'ready' ? 'bg-success-soft/50' : ''
                    }`}
                  >
                    <span className="flex min-w-0 flex-1 items-start gap-3">
                      {working ? <Spinner size={16} className="mt-0.5 text-accent" /> : <StepDot state={state} paused={paused} />}
                      <span className="min-w-0">
                        <span className="block text-body font-medium text-ink">
                          {social && stage === 'voiceover' ? 'Sound' : STAGE_LABEL[stage]}
                          {STAGE_MODEL[stage] && <span className="ml-2 text-caption font-normal text-ink-3">{STAGE_MODEL[stage]}</span>}
                        </span>
                        <span className="block text-caption text-ink-3">
                          {/* A clone may keep the reference's own sound or your music: nothing is read aloud then. */}
                          {social && stage === 'voiceover'
                            ? "The sound the clone uses — new lines read by the AI voice, the reference's own sound or your music. Its timing sets the cuts."
                            : STAGE_HINT[stage]}
                        </span>
                        {working && FAN_OUT.includes(stage) && p?.submitted ? (
                          <span className="mt-1.5 block h-1 w-56 max-w-full overflow-hidden rounded-full bg-accent-line">
                            <span
                              className="block h-full rounded-full bg-accent transition-all duration-500"
                              style={{ width: `${Math.round(((p.ready ?? 0) / p.submitted) * 100)}%` }}
                            />
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className={`shrink-0 pl-7 text-secondary tabular-nums sm:pl-0 ${working ? 'text-accent-hover' : 'text-ink-3'}`}>
                      {paused
                        ? 'Waiting for your approval'
                        : FAN_OUT.includes(stage) && p?.submitted !== undefined
                          ? `${p.submitted} submitted · ${p.ready ?? 0} ready` + (p.failed ? ` · ${p.failed} failed` : '')
                          : state === 'ready'
                            ? 'Ready'
                            : working
                              ? 'Working'
                              : halted
                                ? 'Stopped'
                                : 'Waiting'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {reviewing && (
          <div className="border-t border-line px-5 py-4">
            <Notice tone="warn" title={planOnly ? 'Planning is done — no pictures yet.' : 'Check each frame below before any video is made.'}>
              {planOnly
                ? 'Read each line and picture prompt below and edit any that are wrong (free). Drawing the frames stops again so you can check the pictures before any video is made.'
                : 'Edit a prompt and redraw just that frame (cheap), or edit the motion prompt for free. Videos are most of the cost — approving starts them.'}
            </Notice>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                onClick={() => void approve()}
                disabled={approving || anyBusy || fixing}
                title={anyBusy ? 'Wait for the frames being redrawn to finish' : fixing ? 'Wait for the auto-fix / QC agent to finish' : undefined}
              >
                {approving
                  ? 'Starting…'
                  : planOnly
                    ? `Draw frames · ${costLabel(Math.round(frameCost * 1000) / 1000, prices.billing)}`
                    : `Approve & make videos · ${costLabel(videoCost, prices.billing)}`}
              </Button>
              <Button variant="secondary" onClick={() => void stop()}>
                Discard run
              </Button>
              {(anyBusy || fixing) && (
                <span className="flex items-center gap-1.5 text-caption text-warn">
                  <Spinner size={12} />
                  {anyBusy
                    ? `Redrawing shot ${segments
                        .filter((s) => BUSY.has(s.state))
                        .map((s) => s.index + 1)
                        .join(', ')} — approve when it is done.`
                    : 'The auto-fix / QC agent is checking the frames and may redraw some — approve when it is done.'}
                </span>
              )}
            </div>
            {actionError && <p className="mt-2 text-secondary text-danger">{actionError}</p>}
          </div>
        )}

        <QcRoundsPanel rounds={run.qcRounds} action={fixButton} className="border-t border-line px-5 py-3" />

        {(notice || run.error || run.status === 'failed' || run.status === 'cancelled' || retryNote) && (
          <div className="space-y-3 border-t border-line px-5 py-4">
            {notice && (
              <Notice
                tone={notice.kind === 'failed' ? 'danger' : 'success'}
                action={
                  <IconButton label="Dismiss" size="sm" onClick={() => setNotice(null)}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </IconButton>
                }
              >
                {notice.text}
              </Notice>
            )}
            {run.error && (
              <Notice tone="danger">
                <span className="break-words">{run.error}</span>
              </Notice>
            )}
            {(run.status === 'failed' || run.status === 'cancelled') && (
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="secondary" onClick={() => void retry()} disabled={retrying}>
                  {retrying ? 'Retrying…' : '↻ Retry from where it stopped'}
                </Button>
                <span className="min-w-0 flex-1 text-caption text-ink-3">
                  Keeps what was made. The frames wait for your review again before any clip is paid for.
                </span>
                {actionError && <span className="text-secondary text-danger">{actionError}</span>}
              </div>
            )}
            {retryNote && <p className="text-secondary text-ink-3">{retryNote}</p>}
          </div>
        )}

        {(run.estimate?.total != null || run.actualUsd != null || canNotify === 'default' || !done) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-canvas/60 px-5 py-3 text-secondary text-ink-3">
            {run.estimate?.total != null && (
              <span>
                Estimated <b className="font-medium tabular-nums text-ink-2">${run.estimate.total.toFixed(2)}</b>
              </span>
            )}
            {run.actualUsd != null && (
              <span>
                Spent <b className="font-medium tabular-nums text-ink-2">${run.actualUsd.toFixed(2)}</b> so far
              </span>
            )}
            {/* At a review nothing is settled yet (the frames are paid when the run ends): not "not recorded". */}
            {run.actualUsd == null && done && !REVIEW.has(run.status) && run.estimate?.total != null && <span>Spent: not recorded for this run</span>}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {canNotify === 'default' && (
                <Button variant="ghost" size="sm" onClick={() => void Notification.requestPermission().then(setCanNotify)}>
                  Notify me in the browser
                </Button>
              )}
              {!done && (
                <Button variant="secondary" size="sm" onClick={() => void stop()}>
                  Stop run
                </Button>
              )}
            </span>
          </div>
        )}
      </Card>

      {/* The words to check: a script ad's voiceover, a Social clone's on-screen text. */}
      {run.script.trim() && (
        <ScriptVoicePanel
          runId={run.id}
          social={social}
          transcript={run.soundTranscript}
          voiceLines={run.voiceLines}
          voiceLinesVoiceId={run.voiceLinesVoiceId}
          onChanged={refresh}
          script={run.script}
          audioUrl={run.audioUrl}
          voiceId={run.voiceId}
          speed={run.speed}
          audioSeconds={run.audioSeconds}
          shots={segments}
        />
      )}
      <QcNotesPanel runId={runId} />
      <RunMetricsPanel runId={runId} />
      {segments.length > 0 && (
        <section className="mt-8">
          <SectionHeader
            title={
              <>
                Shots <span className="ml-1 font-normal tabular-nums text-ink-4">{segments.length}</span>
              </>
            }
            description={
              reviewing
                ? 'Editing a prompt is free. Redrawing a frame is one still. Re-rolling videos is not.'
                : ready
                  ? 'Fix individual clips in the Editor.'
                  : 'Frames appear here as they are drawn.'
            }
          />
          <div className="space-y-3">
            {segments.map((s) => (
              <ShotCard
                key={s.id}
                segment={s}
                editable={reviewing}
                canRedraw={!planOnly}
                redrawCost={costLabel(estimateFrameRedraw(s.needsEndFrame, prices, Boolean(s.sceneUrl)), prices.billing)}
                canRegenerate={ready}
                cost={data.costs?.[s.id]}
                billing={prices.billing}
                runId={runId}
                others={segments.filter((o) => o.id !== s.id && o.sceneUrl).map((o) => ({ key: o.key, index: o.index }))}
                kept={(run.qcRounds?.keep ?? []).includes(s.id)}
                models={models}
                runModels={{
                  image: pickerModelLabel(models.image, run.imageModel, run.imageProvider) ?? imageModel,
                  video: pickerModelLabel(models.video, run.videoModel, run.videoProvider) ?? videoModel,
                }}
                onChanged={refresh}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`transition-transform ${open ? 'rotate-180' : ''}`}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** A pipeline step's state: done ✓, failed !, paused at the review ❚❚, or waiting. */
function StepDot({ state, paused }: { state: string; paused: boolean }) {
  const cls =
    state === 'ready'
      ? 'border-success bg-success text-white'
      : state === 'failed'
        ? 'border-danger bg-danger text-white'
        : paused
          ? 'border-warn bg-warn text-white'
          : 'border-line-strong bg-surface';
  return (
    <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${cls}`} aria-hidden>
      {state === 'ready' ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      ) : state === 'failed' ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round">
          <path d="M12 6v7M12 18h.01" />
        </svg>
      ) : paused ? (
        <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor">
          <rect x="5" y="4" width="5" height="16" rx="1" />
          <rect x="14" y="4" width="5" height="16" rx="1" />
        </svg>
      ) : null}
    </span>
  );
}

/**
 * One shot: its frame beside the prompts that drew it, so the two can be
 * judged together. At the review the prompts are editable; elsewhere they are
 * a record of what was sent.
 */
function ShotCard(props: {
  segment: Segment;
  editable: boolean;
  /** False at a plan-only review: frames are drawn together by "Draw frames". */
  canRedraw: boolean;
  redrawCost: string;
  /** The run is finished: a clip the check flagged can be made again, at the user's say. */
  canRegenerate?: boolean;
  cost?: ShotCost;
  billing?: boolean;
  runId: string;
  /** The run's other copied shots, for "match the backdrop of". */
  others: { key: string; index: number }[];
  /** Kept as it is: the QC auto-fix skips it. */
  kept: boolean;
  /** The models this shot's next try can switch to, and the run's own by name. */
  models: { image: ModelOption[]; video: ModelOption[] };
  runModels: { image: string | null; video: string | null };
  onChanged: () => void;
}) {
  const s = props.segment;
  // Another model for this shot's next try (a failed check), "" = the run's own. That take only.
  const [imagePick, setImagePick] = useState('');
  const [videoPick, setVideoPick] = useState('');
  const imageBody = imagePick ? { imageProvider: imagePick } : {};
  const videoBody = videoPick ? { videoProvider: videoPick } : {};
  const imageModelPick: ModelPick = { options: props.models.image, value: imagePick, onChange: setImagePick, runLabel: props.runModels.image };
  const videoModelPick: ModelPick = { options: props.models.video, value: videoPick, onChange: setVideoPick, runLabel: props.runModels.video };
  const savedFrame = s.frameSubject || s.framePrompt;
  const savedMotion = s.animationSubject || s.animationPrompt;
  const [frameText, setFrameText] = useState(savedFrame);
  const [motionText, setMotionText] = useState(savedMotion);
  // A copied shot that lands on a second picture (a jersey turned to its back)
  // has its own end-frame text, editable like the start's.
  const hasEndField = Boolean(s.sceneUrl && (s.needsEndFrame || s.endFrameUrl));
  const savedEnd = s.endFramePrompt ?? '';
  const [endText, setEndText] = useState(savedEnd);
  const [synced, setSynced] = useState({ frame: savedFrame, motion: savedMotion, end: savedEnd });
  const [pending, setPending] = useState<'save' | 'redraw' | 'fix' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the last QC fix did, so a press never looks like nothing happened. */
  const [notice, setNotice] = useState<string | null>(null);

  // Take server changes (a redraw rewrote the prompts, another tab edited them)
  // unless the field has unsaved edits of its own.
  if (synced.frame !== savedFrame || synced.motion !== savedMotion || synced.end !== savedEnd) {
    if (frameText === synced.frame) setFrameText(savedFrame);
    if (motionText === synced.motion) setMotionText(savedMotion);
    if (endText === synced.end) setEndText(savedEnd);
    setSynced({ frame: savedFrame, motion: savedMotion, end: savedEnd });
  }

  const endDirty = hasEndField && endText.trim() !== savedEnd.trim();
  const dirty = frameText.trim() !== savedFrame.trim() || motionText.trim() !== savedMotion.trim() || endDirty;
  const frameDirty = frameText.trim() !== savedFrame.trim() || endDirty;
  const busy = BUSY.has(s.state);
  const isPackShot = s.mediaSource === 'reference';

  async function save(): Promise<boolean> {
    const res = await fetch(`/api/segments/${s.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ frameSubject: frameText, animationSubject: motionText, ...(hasEndField ? { endFramePrompt: endText } : {}) }),
    });
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? 'Could not save.');
      return false;
    }
    return true;
  }

  async function onSave() {
    setPending('save');
    setError(null);
    if (await save()) props.onChanged();
    setPending(null);
  }

  /** The frame check's fix, run only now that the user asked: that frame stepped back. */
  async function onZoomOut(frame: 'start' | 'end') {
    setPending('fix');
    setError(null);
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'zoom_out', frame }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not zoom out.');
    setPending(null);
    props.onChanged();
  }

  /** A clip the check flagged, made again from the same frame — the user's call. */
  /** An earlier version of the frames, put back — free, nothing is drawn. */
  async function onRestore(index: number) {
    if (
      s.videoUrl &&
      !(await confirmDialog({
        title: 'Restore the earlier frame?',
        message: 'This shot already has a clip made from the current frame. The clip stays until you regenerate it.',
        confirmLabel: 'Restore',
      }))
    )
      return;
    setPending('fix');
    setError(null);
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'restore_frames', index }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not restore.');
    else setNotice('Earlier frame restored.');
    setPending(null);
    props.onChanged();
  }

  /** The frame check's fix for a frame drawn too far: cropped on our own pixels, free, at once. */
  async function onCropIn(frame: 'start' | 'end') {
    setPending('fix');
    setError(null);
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'crop_in', frame }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not crop.');
    setPending(null);
    props.onChanged();
  }

  /** A check's suggested prompts, into the fields, to edit before saving or redrawing. */
  function editSuggestion(sug: PromptSuggestion) {
    const fields = [sug.picture && 'Picture', sug.endPicture && 'End frame', sug.motion && 'Motion'].filter(Boolean).join(' and ');
    const already =
      (!sug.picture || sug.picture.trim() === frameText.trim()) &&
      (!sug.endPicture || sug.endPicture.trim() === endText.trim()) &&
      (!sug.motion || sug.motion.trim() === motionText.trim());
    if (sug.picture) setFrameText(sug.picture);
    if (sug.endPicture) setEndText(sug.endPicture);
    if (sug.motion) setMotionText(sug.motion);
    setNotice(
      already
        ? `${fields} already hold${fields.includes(' and ') ? '' : 's'} the suggested text.`
        : `Copied into ${fields} above — edit it if you like, then ${sug.picture || sug.endPicture ? 'Redraw frame' : 'Save'}.`,
    );
  }

  /**
   * Save the suggested prompts — the user pressed it. A new Picture is drawn
   * at once; a Motion alone changes no picture (it is used when the video is
   * made), so the frames are checked again instead, to clear what it fixed.
   */
  async function applyFrameSuggestion(sug: PromptSuggestion) {
    const redraws = Boolean(sug.picture || sug.endPicture);
    const ask = redraws ? 'Save the suggested prompt and redraw this frame?' : 'Save the suggested Motion? The frame stays as it is; the check runs again.';
    if (
      !(await confirmDialog({
        title: redraws ? 'Redraw this frame?' : 'Save the suggested motion?',
        message: ask,
        confirmLabel: redraws ? 'Save & redraw' : 'Save',
      }))
    )
      return;
    setPending('fix');
    setError(null);
    setNotice(null);
    const saved = await fetch(`/api/segments/${s.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(sug.picture ? { frameSubject: sug.picture } : {}),
        ...(sug.endPicture ? { endFramePrompt: sug.endPicture } : {}),
        ...(sug.motion ? { animationSubject: sug.motion } : {}),
      }),
    });
    if (!saved.ok) {
      setError((await saved.json().catch(() => ({}))).error ?? 'Could not save the prompt.');
      setPending(null);
      return;
    }
    if (redraws) {
      const res = await fetch(`/api/segments/${s.id}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'redraw_frame', ...imageBody }),
      });
      if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not redraw.');
      else setNotice('Prompt saved — redrawing the frame.');
    } else {
      setNotice('Motion saved — checking the frames again…');
      props.onChanged();
      const res = await fetch(`/api/segments/${s.id}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'recheck_frames' }),
      });
      setNotice(res.ok ? 'Motion saved and frames checked again.' : 'Motion saved; the check did not run again.');
    }
    setPending(null);
    props.onChanged();
  }

  /** Save the suggested motion and make the clip again — the user pressed it. */
  async function applyClipSuggestion(sug: PromptSuggestion) {
    if (
      !sug.motion ||
      !(await confirmDialog({
        title: 'Make this clip again?',
        message: 'Saves the suggested motion and makes the clip again. It is a new video generation.',
        confirmLabel: 'Save & make clip',
      }))
    )
      return;
    setPending('fix');
    setError(null);
    // Saved first, then a video-only take: the approved frame stays as it is.
    const saved = await fetch(`/api/segments/${s.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ animationSubject: sug.motion }),
    });
    if (!saved.ok) {
      setError((await saved.json().catch(() => ({}))).error ?? 'Could not save the motion.');
      setPending(null);
      return;
    }
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'regenerate', mode: 'video_only', ...videoBody }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not regenerate.');
    setPending(null);
    props.onChanged();
  }

  async function onRegenerateClip() {
    if (
      !(await confirmDialog({
        title: s.videoUrl ? 'Make this clip again?' : 'Make this clip?',
        message: s.videoUrl ? 'From the same frame. It is a new video generation.' : 'From the approved frame. It is a video generation.',
        confirmLabel: 'Make clip',
      }))
    )
      return;
    setPending('fix');
    setError(null);
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'regenerate', mode: 'video_only', ...videoBody }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not regenerate.');
    setPending(null);
    props.onChanged();
  }

  async function onRedraw() {
    if (
      isPackShot &&
      !(await confirmDialog({
        title: 'Redraw the real product photo?',
        message:
          'This shot uses your real product photo, so the label is exact. Redrawing replaces it with a generated image, and generated labels are often garbled.',
        confirmLabel: 'Redraw anyway',
      }))
    ) {
      return;
    }
    setPending('redraw');
    setError(null);
    // Unsaved edits are what the reviewer means to draw — save them first.
    if (dirty && !(await save())) {
      setPending(null);
      return;
    }
    const res = await fetch(`/api/segments/${s.id}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'redraw_frame', ...imageBody }),
    });
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not redraw.');
    setPending(null);
    props.onChanged();
  }

  const stateTone = s.videoUrl ? 'success' : busy ? 'accent' : s.error ? 'danger' : s.frameUrl ? 'neutral' : 'neutral';
  const playable = s.videoUrl && !s.videoUrl.startsWith('mock://') ? s.videoUrl : null;

  // A shot made from two key frames shows them side by side, start → end, so the pair is judged together.
  const paired = Boolean(s.endFrameUrl || s.needsEndFrame);
  const real = (u: string | null | undefined) => Boolean(u && !u.startsWith('mock://'));

  return (
    <div className="flex flex-col gap-4 rounded-card border border-line bg-surface p-4 sm:flex-row">
      <div className={`flex shrink-0 flex-col gap-1.5 ${paired ? 'sm:w-[236px]' : 'sm:w-[120px]'}`}>
        <div className="flex gap-2">
        <div className={`relative aspect-[9/16] overflow-hidden rounded-control bg-subtle ${paired ? 'w-[110px] sm:w-1/2' : 'w-[96px] sm:w-full'}`}>
          {real(s.frameUrl) ? (
            <a href={s.frameUrl!} target="_blank" rel="noreferrer" title="Open the start frame full size">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.frameUrl!} alt={`${s.key} start`} className="h-full w-full object-cover" />
            </a>
          ) : (
            <span className="grid h-full place-items-center px-2 text-center text-caption text-ink-3">{s.frameUrl ? 'Mock frame' : 'Not drawn yet'}</span>
          )}
          {paired && <FrameTag>Start</FrameTag>}
          {busy && (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/55 px-1 text-center text-caption font-medium text-white">
              <Spinner size={20} className="text-white" />
              {s.state === 'video_working' ? 'Making video…' : s.state === 'frame_working' ? 'Drawing frame…' : 'Queued…'}
            </span>
          )}
          {!busy && playable && (
            <a
              href={playable}
              target="_blank"
              rel="noreferrer"
              title="Play clip"
              aria-label="Play clip"
              className="absolute bottom-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-black/60 text-white shadow-pop hover:bg-black/75"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
              </svg>
            </a>
          )}
        </div>
        {paired && (
          <div className="relative aspect-[9/16] w-[110px] overflow-hidden rounded-control bg-subtle sm:w-1/2">
            {real(s.endFrameUrl) ? (
              <a href={s.endFrameUrl!} target="_blank" rel="noreferrer" title="Open the end frame full size">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={s.endFrameUrl!} alt={`${s.key} end`} className="h-full w-full object-cover" />
              </a>
            ) : (
              <span className="grid h-full place-items-center px-2 text-center text-caption text-ink-3">{s.endFrameUrl ? 'Mock frame' : 'Not drawn yet'}</span>
            )}
            <FrameTag>End</FrameTag>
          </div>
        )}
        </div>
        {/* The reference's own moments the pair was drawn from, small, to compare at a glance. */}
        {s.sceneUrl && real(s.sceneUrl) && (
          <div className="flex items-start gap-2">
            {[s.sceneUrl, paired ? s.sceneEndUrl : null].map((u, k) =>
              u && real(u) ? (
                <a key={k} href={u} target="_blank" rel="noreferrer" title={k ? 'Reference end frame' : 'Reference start frame'} className={`relative block aspect-[9/16] overflow-hidden rounded-md bg-subtle opacity-90 hover:opacity-100 ${paired ? 'w-1/3' : 'w-1/2'}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={u} alt={k ? 'reference end' : 'reference start'} className="h-full w-full object-cover" />
                </a>
              ) : null,
            )}
            <span className="text-caption leading-tight text-ink-3">Reference{paired ? ' start · end' : ''}</span>
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="text-subsection text-ink">Shot {s.index + 1}</span>
          <span className="text-caption tabular-nums text-ink-3">
            {s.startS.toFixed(2)}s – {s.endS.toFixed(2)}s
          </span>
          <Badge tone={stateTone} pulse={busy}>
            {s.state.replace(/_/g, ' ')}
          </Badge>
          <Badge>{s.shotType}</Badge>
          <Badge>{s.styleId}</Badge>
          {s.characterKey && <Badge>character {s.characterKey}</Badge>}
          {s.productInShot && <Badge>product</Badge>}
          {isPackShot && <Badge tone="accent">real product photo</Badge>}
          <ShotCostChip cost={props.cost} billing={props.billing} />
        </div>
        <RepeatedFailure cost={props.cost} className="mb-2" />
        <AutoFixNote cost={props.cost} className="mb-2" />
        <label className="mb-2 flex w-fit cursor-pointer items-center gap-2 text-secondary text-ink-2" title="The QC auto-fix (Settings › QC & auto-fix) never makes a kept shot again.">
          <input
            type="checkbox"
            checked={props.kept}
            onChange={(e) =>
              void fetch(`/api/runs/${props.runId}/auto-fix`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ segmentId: s.id, keep: e.target.checked }),
              }).then(props.onChanged)
            }
          />
          Keep as is (auto-fix skips this shot)
        </label>
        {(s.sceneUrl || s.fitToShot) && !s.videoUrl && <VeoRiskNote seg={s} className="mb-2" />}
        <p className="mb-3 break-words text-body italic text-ink-2">“{s.text}”</p>

        {props.editable ? (
          <div className="space-y-3">
            <PromptField
              label="Picture"
              hint="What the starter frame shows — redraw to apply"
              value={frameText}
              onChange={setFrameText}
              disabled={busy || isPackShot}
            />
            {hasEndField && (
              <PromptField
                label="End frame"
                hint="What the last frame shows (where the clip lands) — redraw to apply"
                value={endText}
                onChange={setEndText}
                disabled={busy}
              />
            )}
            <PromptField
              label="Motion"
              hint="What happens in the clip — used when videos are made, free to edit"
              value={motionText}
              onChange={setMotionText}
              disabled={busy}
            />
            {/* A copied Social shot moves as its reference does, camera included, on
                purpose: these warnings are for scenes the model invents. */}
            {!isPackShot &&
              !s.sceneUrl &&
              !s.fitToShot &&
              motionWarnings(motionText).map((w) => (
                <p key={w} className="text-caption text-warn">
                  ⚠ {w}
                </p>
              ))}
            {s.sceneUrl && props.others.length > 0 && (
              <label className="flex flex-wrap items-center gap-2 text-caption text-ink-2" title="When this frame is drawn or redrawn, that shot's frame is handed to the image model as the backdrop to match: same material, colour and texture.">
                Match the backdrop of
                <select
                  className="rounded-md border border-line bg-surface px-2 py-1 text-caption text-ink"
                  value={s.setRef ?? ''}
                  disabled={busy || pending !== null}
                  onChange={(e) => {
                    // Read now: the select is controlled, so React puts the saved value back before the answer comes.
                    const picked = e.target.value;
                    void fetch(`/api/segments/${s.id}`, {
                      method: 'PATCH',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ setRef: picked || null }),
                    }).then(async (res) => {
                      if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Could not save.');
                      else setNotice(picked ? 'Saved — the next redraw matches that shot’s backdrop.' : 'Saved — the next redraw matches a shot set to match this one, if any.');
                      props.onChanged();
                    });
                  }}
                >
                  <option value="">auto (a shot set to match this one, if any)</option>
                  {props.others.map((o) => (
                    <option key={o.key} value={o.key}>
                      Shot {o.index + 1}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {dirty && (
                <Button size="sm" variant="secondary" onClick={() => void onSave()} disabled={pending !== null || busy}>
                  {pending === 'save' ? 'Saving…' : 'Save · free'}
                </Button>
              )}
              {props.canRedraw && (
                <Button size="sm" variant={frameDirty ? 'primary' : 'secondary'} onClick={() => void onRedraw()} disabled={pending !== null || busy}>
                  {pending === 'redraw' || busy
                    ? 'Redrawing…'
                    : `↻ Redraw frame${withPick(imageModelPick)} · ${props.redrawCost}`}
                </Button>
              )}
              {props.canRedraw && frameDirty && !busy && <span className="text-caption text-ink-3">Picture edited — redraw to see it.</span>}
            </div>
          </div>
        ) : (
          (savedFrame || savedMotion) && (
            <details className="group rounded-control border border-line bg-canvas/60">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-secondary font-medium text-ink-2 [&::-webkit-details-marker]:hidden">
                Show prompt
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                  className="transition-transform group-open:rotate-180"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <div className="space-y-2 border-t border-line px-3 py-2.5">
                {savedFrame && (
                  <p className="break-words text-secondary leading-relaxed text-ink-2">
                    <span className="mr-1 font-medium text-ink-3">Picture</span>
                    {savedFrame}
                  </p>
                )}
                {savedMotion && (
                  <p className="break-words text-secondary leading-relaxed text-ink-2">
                    <span className="mr-1 font-medium text-ink-3">Motion</span>
                    {savedMotion}
                  </p>
                )}
              </div>
            </details>
          )
        )}
        <div className="mt-2 space-y-2 empty:hidden">
          {error && <p className="text-secondary text-danger">{error}</p>}
          {notice && (
            <p className="text-secondary text-success">
              {pending === 'fix' ? '⏳ ' : '✓ '}
              {notice}
            </p>
          )}
          {!error && s.error && <VendorErrorNote error={s.error} />}
          {s.frameUrl && !s.videoUrl && (
            <FrameQcNote
              qc={s.frameQc}
              hasEndFrame={Boolean(s.endFrameUrl)}
              frameUrl={s.frameUrl}
              endFrameUrl={s.endFrameUrl}
              busy={busy || pending !== null}
              segmentId={s.id}
              onReported={props.onChanged}
              onZoomOut={props.editable ? (f) => void onZoomOut(f) : undefined}
              onCropIn={props.editable ? (f) => void onCropIn(f) : undefined}
              onRedraw={props.editable && props.canRedraw ? () => void onRedraw() : undefined}
              onEditSuggestion={props.editable && s.frameQc?.suggestion ? () => editSuggestion(s.frameQc!.suggestion!) : undefined}
              onApplySuggestion={
                props.editable && props.canRedraw && s.frameQc?.suggestion ? () => void applyFrameSuggestion(s.frameQc!.suggestion!) : undefined
              }
              model={imageModelPick}
            />
          )}
          <FrameHistory
            history={s.frameHistory}
            busy={busy || pending !== null}
            onRestore={props.editable || props.canRegenerate ? (i) => void onRestore(i) : undefined}
          />
          {/* A shot whose clip failed (or was never made) in a finished run: make it
              from the approved frame — only when the user presses it. */}
          {props.canRegenerate && s.frameUrl && !s.videoUrl && !busy && (
            <Notice
              tone="danger"
              title={`This shot has no clip${s.error ? ' — the last try failed' : ''}.`}
              action={
                <Button size="sm" variant="secondary" disabled={pending !== null} onClick={() => void onRegenerateClip()}>
                  ↻ Make clip{withPick(videoModelPick)}
                </Button>
              }
            >
              From the approved frame; nothing is made until you press it.
              <ModelChoice kind="video" {...videoModelPick} disabled={pending !== null} />
            </Notice>
          )}
          {s.videoUrl && (
            <QcNote
              qc={s.qc}
              busy={busy || pending !== null}
              segmentId={s.id}
              onReported={props.onChanged}
              onRegenerate={props.canRegenerate && s.qc && s.qc.verdict !== 'pass' ? () => void onRegenerateClip() : undefined}
              onApplySuggestion={props.canRegenerate && s.qc?.suggestion ? () => void applyClipSuggestion(s.qc!.suggestion!) : undefined}
              model={videoModelPick}
            />
          )}
          <ClipTools key={s.videoUrl ?? 'none'} seg={s} editable={Boolean(props.canRegenerate)} busy={busy || pending !== null} onChanged={props.onChanged} />
        </div>
      </div>
    </div>
  );
}

/** "Start" / "End" on a key frame of a pair. */
function FrameTag({ children }: { children: React.ReactNode }) {
  return (
    <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
      {children}
    </span>
  );
}

function PromptField(props: { label: string; hint: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <Field label={props.label} hint={props.hint}>
      <Textarea value={props.value} onChange={(e) => props.onChange(e.target.value)} disabled={props.disabled} rows={3} className="resize-y text-secondary" />
    </Field>
  );
}

function formatElapsed(s: number): string {
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}
