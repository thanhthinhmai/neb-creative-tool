'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, buttonClass, CONTROL, CONTROL_SIZE, IconButton, Menu, Notice, Segmented, Select as UiSelect, Slider, Spinner, confirmDialog, toast } from '@/components/ui';
import {
  CAPTION_ANIMATIONS,
  CAPTION_CASES,
  CAPTION_FONTS,
  CAPTION_PRESETS,
  CAPTION_TREATMENTS,
  CAP_HEIGHT_PER_EM,
  HEADLINE_MAX_CHARS,
  captionChunks,
  displayText,
  overlayParts,
  parseHeadline,
  treatmentColours,
  type CaptionStyle,
} from '@/lib/domain/captions';
import { Timeline } from './Timeline';
import { MusicPanel } from './MusicPanel';
import { PLAYBACK_SPEEDS, atSpeed } from '@/lib/domain/playbackSpeed';
import { GenerateModal } from './GenerateModal';
import { VendorErrorNote } from '../VendorErrorNote';
import { FrameQcNote, QcNote } from '../QcNote';
import { ClipTools } from '../ClipTools';
import { RepeatedFailure, ShotCostChip, VeoRiskNote } from '../ShotCost';
import { costLabel, estimateRegen } from '@/lib/domain/pricing';
import type { GenLength } from '@/lib/domain/types';
import { safeZoneForAspect } from '@/lib/domain/safeZone';
import { ExportsButton } from './ExportsPanel';
import {
  ClipThumb,
  Chip,
  captionCss,
  captionAnimation,
  SocialOverlay,
  formatTime,
  isVideoUrl,
  type EditorData,
  type EditorSegment,
} from './shared';

const ASPECT_CLASS: Record<string, string> = {
  '9:16': 'aspect-[9/16]',
  '4:5': 'aspect-[4/5]',
  '1:1': 'aspect-square',
  '16:9': 'aspect-video',
};

export function Editor({ runId }: { runId: string }) {
  const [data, setData] = useState<EditorData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(34);
  // The platform-UI guide on the canvas (lib/domain/safeZone.ts).
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [tab, setTab] = useState<'clips' | 'voice' | 'music'>('clips');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [style, setStyle] = useState<CaptionStyle | null>(null);
  const [colourTarget, setColourTarget] = useState<'fill' | 'outline' | 'background'>('fill');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [exportState, setExportState] = useState<'idle' | 'queued' | 'running' | 'done' | 'failed'>('idle');
  const [exportUrl, setExportUrl] = useState<string | null>(null);
  // Speed of the whole ad. Preview plays at it; export renders at it.
  const [speed, setSpeed] = useState<number | null>(null);
  const [exportSpeed, setExportSpeed] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  // The export no longer shows the ad as it is (a clip redone, a caption or
  // the speed changed since): Download renders afresh, then saves that file.
  const [exportOutdated, setExportOutdated] = useState(true);
  const [outdatedBecause, setOutdatedBecause] = useState<string | null>(null);
  const [downloadPending, setDownloadPending] = useState(false);
  const wantDownload = useRef(false);
  const fileName = useRef('ad');
  const [canUpscale, setCanUpscale] = useState(false);
  const [upscale, setUpscale] = useState(false);
  const [headline, setHeadline] = useState<string | null>(null);
  const [assetsOpen, setAssetsOpen] = useState(true);
  const [generateTab, setGenerateTab] = useState<'regenerate' | 'replace' | 'new'>('regenerate');
  const [generateAssetId, setGenerateAssetId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const captionsRef = useRef<HTMLDivElement>(null);
  const headlineRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/editor/${runId}`, { cache: 'no-store' });
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? `Failed to load (${res.status})`);
      return;
    }
    const json: EditorData = await res.json();
    setData(json);
    setStyle((prev) => prev ?? json.project.captionStyle);
    setHeadline((prev) => prev ?? parseHeadline(json.project.headline)?.text ?? '');
    setSpeed((prev) => prev ?? json.project.speed ?? 1);
  }, [runId]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Poll while anything is in flight.
   *
   * Editor operations are enqueued, not executed in the request — the POST
   * returns 202 and a worker does the vendor call, which takes minutes with a
   * real provider. These states are the progress signal.
   */
  const inFlight = useMemo(() => {
    const busySegment = (data?.segments ?? []).some((s) =>
      ['queued', 'frame_working', 'video_working'].includes(s.state),
    );
    const busyAsset = (data?.assets ?? []).some((a) => ['queued', 'working'].includes(a.state));
    return busySegment || busyAsset;
  }, [data]);

  useEffect(() => {
    if (!inFlight) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [inFlight, load]);

  /**
   * Export runs on the worker — a two-minute ad is a minute of encoding — so
   * this polls rather than waiting on the request.
   */
  const pollExport = useCallback(async () => {
    const res = await fetch(`/api/editor/${runId}/export`, { cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    setExportState(j.status === 'none' ? 'idle' : j.status === 'done' ? 'done' : j.status);
    setExportUrl(j.exportUrl ?? null);
    setExportSpeed(j.exportSpeed ?? null);
    setExportError(j.error ?? null);
    setCanUpscale(j.upscaleAvailable === true);
    setExportOutdated(j.outdated !== false);
    setOutdatedBecause(j.outdatedBecause ?? null);
    // A download asked for while the file was behind: saved as soon as the
    // fresh render is in, without a second click.
    if (wantDownload.current && j.status === 'done' && j.exportUrl && !j.outdated) {
      wantDownload.current = false;
      setDownloadPending(false);
      const a = document.createElement('a');
      a.href = j.exportUrl;
      a.download = `${fileName.current} ${j.exportSpeed ?? 1}x.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else if (wantDownload.current && j.status === 'failed') {
      wantDownload.current = false;
      setDownloadPending(false);
    }
  }, [runId]);

  useEffect(() => {
    void pollExport();
  }, [pollExport]);

  useEffect(() => {
    if (exportState !== 'queued' && exportState !== 'running') return;
    const t = setInterval(() => void pollExport(), 2000);
    return () => clearInterval(t);
  }, [exportState, pollExport]);

  /** Saved straight away: it is a project setting, not part of the caption undo stack. */
  async function changeSpeed(next: number) {
    setSpeed(next);
    await fetch(`/api/editor/${runId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ speed: next }),
    }).catch(() => null);
    void pollExport(); // the file is now at another speed than the one chosen
  }

  /**
   * Download the ad as it is now: the file straight away when it is current,
   * else a fresh render first, saved by pollExport when it lands.
   */
  async function downloadLatest() {
    wantDownload.current = true;
    setDownloadPending(true);
    if (exportState !== 'queued' && exportState !== 'running') await startExport();
  }

  async function startExport() {
    setExportError(null);
    setExportState('queued');
    const res = await fetch(`/api/editor/${runId}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ upscale: canUpscale && upscale }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setExportState('failed');
      setExportError(j.error ?? 'Could not start the export.');
      wantDownload.current = false;
      setDownloadPending(false);
    }
  }

  // A download waiting on a render that started before the latest change:
  // that file is old on arrival, so one more render follows.
  useEffect(() => {
    if (wantDownload.current && exportState === 'done' && exportOutdated) void startExport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportState, exportOutdated]);

  // The download's file name, and whether the export is still current: asked
  // again whenever the editor's data changes (a clip redone lands here).
  useEffect(() => {
    if (!data) return;
    fileName.current = fileBase(data.run.name);
    const t = setTimeout(() => void pollExport(), 0);
    return () => clearTimeout(t);
  }, [data, pollExport]);

  const duration = data?.run.audioSeconds ?? 0;
  const words = useMemo(() => data?.run.words ?? [], [data]);
  const segments = useMemo(() => data?.segments ?? [], [data]);

  /**
   * Playback.
   *
   * With a real TTS provider the audio master is an actual file, and it drives
   * the transport — which is the only way to hear whether the captions and the
   * clip boundaries really line up with the read. Under mock providers the URL
   * is `mock://…` and there is nothing to play, so the clock falls back to
   * requestAnimationFrame over the known duration.
   */
  const audioUrl = data?.run.audioUrl ?? null;
  const hasRealAudio = Boolean(audioUrl && !audioUrl.startsWith('mock://'));
  const audioRef = useRef<HTMLAudioElement>(null);
  const rate = speed ?? 1;

  // The voiceover plays at the chosen speed with its pitch kept, as the export
  // will. The playhead stays in 1x timeline seconds (el.currentTime), so the
  // captions and clip boundaries keep matching without any re-timing.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.preservesPitch = true;
    el.defaultPlaybackRate = rate;
    el.playbackRate = rate;
  }, [rate, hasRealAudio]);

  useEffect(() => {
    if (!playing || duration === 0) return;

    if (hasRealAudio && audioRef.current) {
      const el = audioRef.current;
      void el.play().catch(() => setPlaying(false));
      let raf = 0;
      const follow = () => {
        setPlayhead(el.currentTime);
        if (el.ended) setPlaying(false);
        raf = requestAnimationFrame(follow);
      };
      raf = requestAnimationFrame(follow);
      return () => {
        cancelAnimationFrame(raf);
        el.pause();
      };
    }

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = ((now - last) / 1000) * rate;
      last = now;
      setPlayhead((t) => {
        const next = t + dt;
        if (next >= duration) {
          setPlaying(false);
          return duration;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration, hasRealAudio, rate]);

  /** Seeking while paused must move the audio too, or play resumes from stale. */
  const seek = useCallback(
    (t: number) => {
      setPlayhead(t);
      if (audioRef.current) audioRef.current.currentTime = t;
    },
    [],
  );

  const activeSegment = useMemo(
    () => segments.find((s) => playhead >= s.startS && playhead < s.endS) ?? segments[0] ?? null,
    [segments, playhead],
  );
  // What the captions show now — the same chunks the export draws (one word, or the reference's caption length).
  const chunks = useMemo(() => (style ? captionChunks(words, style) : []), [words, style]);
  const activeWord = useMemo(() => {
    const c = chunks.find((x) => playhead >= x.start && playhead < x.end);
    return c ? { start: c.start, word: c.words.map((w) => w.replace(/[.,!?;:]$/, '')).join(' ') } : null;
  }, [chunks, playhead]);
  const selected = segments.find((s) => s.id === selectedId) ?? null;
  // The clip right before the selected one: its last frame can start this shot.
  const previous = selected ? (segments.find((s) => s.index === selected.index - 1) ?? null) : null;

  /**
   * Undo / redo over what the editor owns locally: caption styling and the
   * headline. Clip swaps and regenerations are server operations that cost
   * money, so they are not on this stack — undoing one would mean another
   * vendor call, not a step back.
   *
   * Edits within half a second of each other collapse into one step, so
   * dragging a colour picker or typing a headline undoes as a single change
   * rather than one keystroke at a time.
   */
  type Snapshot = { style: CaptionStyle; headline: string };
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const lastEditAt = useRef(0);

  function commit(next: Partial<Snapshot>) {
    if (!style || headline === null) return;
    const now = Date.now();
    if (now - lastEditAt.current > 500) setPast((p) => [...p.slice(-99), { style, headline }]);
    lastEditAt.current = now;
    setFuture([]);
    if (next.style) setStyle(next.style);
    if (next.headline !== undefined) setHeadline(next.headline);
  }

  function undo() {
    const prev = past[past.length - 1];
    if (!prev || !style || headline === null) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [{ style, headline }, ...f]);
    setStyle(prev.style);
    setHeadline(prev.headline);
    lastEditAt.current = 0;
  }

  function redo() {
    const next = future[0];
    if (!next || !style || headline === null) return;
    setFuture(future.slice(1));
    setPast((p) => [...p, { style, headline }]);
    setStyle(next.style);
    setHeadline(next.headline);
    lastEditAt.current = 0;
  }

  // Ctrl/⌘+Z and Ctrl/⌘+Shift+Z (or Ctrl+Y). Left alone inside text fields,
  // where the browser's own undo is what anyone typing expects.
  const historyRef = useRef({ undo, redo });
  useEffect(() => {
    historyRef.current = { undo, redo };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) historyRef.current.undo();
      else if ((key === 'z' && e.shiftKey) || key === 'y') historyRef.current.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Autosave caption styling and the headline. Skips the first render so
  // merely opening the editor never writes.
  //
  // Keyed on `loaded`, never on `data`: data is replaced on every poll while
  // a clip generates, and depending on it re-saved an unchanged style every
  // 1.5s — a GET/PATCH pair in a loop for as long as anything was in flight.
  const loaded = data !== null;
  const firstSave = useRef(true);
  useEffect(() => {
    if (!style || headline === null || !loaded) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    setSaveState('saving');
    const t = setTimeout(async () => {
      await fetch(`/api/editor/${runId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ captionStyle: style, headline: { text: headline } }),
      }).catch(() => null);
      setSaveState('saved');
    }, 600);
    return () => clearTimeout(t);
  }, [style, headline, runId, loaded]);

  async function uploadClip(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/editor/${runId}/clips/upload`, { method: 'POST', body: form });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? `Upload failed (${res.status})`);
      }
      setTab('clips');
      await load();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }

  function openGenerate(tab: 'regenerate' | 'replace' | 'new', assetId: string | null = null) {
    setGenerateTab(tab);
    setGenerateAssetId(assetId);
    setGenerateOpen(true);
  }

  if (error)
    return (
      <div className="p-8">
        <Notice tone="danger">{error}</Notice>
      </div>
    );
  if (!data || !style || headline === null) {
    return (
      <p className="flex items-center gap-2 p-8 text-body text-ink-3">
        <Spinner size={16} /> Loading editor…
      </p>
    );
  }

  // On-screen text copied from the reference: it keeps the reference's look until the user restyles
  // here — any change below draws it in the Inspector's style too (overlayLook "caption").
  const hasSocialText = segments.some((s) => s.overlayText && s.overlayStyle?.look === 'social');
  const restyled = (s: CaptionStyle): CaptionStyle => (hasSocialText ? { ...s, overlayLook: 'caption' } : s);
  const patch = (p: Partial<CaptionStyle>) => commit({ style: restyled({ ...style, ...p }) });
  // Where the export puts preset captions, the headline and coarse on-screen text (lib/render/captions.ts).
  const zone = safeZoneForAspect(data.run.aspectRatio);
  const pct = (f: number) => `${Math.round(f * 1000) / 10}%`;
  const needsReview = segments.filter(
    (s) => s.state === 'needs_review' || s.state === 'failed',
  ).length;
  const exporting = exportState === 'queued' || exportState === 'running';
  const fileCurrent = Boolean(exportUrl && !exportOutdated && !downloadPending && !exporting);
  const busyStates = ['queued', 'frame_working', 'video_working'];

  return (
    // Fills what the window has left under the account banners (app/layout.tsx main), not a whole window.
    <div data-fill-screen className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      {/* The audio master. Hidden — the transport controls below drive it. */}
      {hasRealAudio && <audio ref={audioRef} src={audioUrl!} preload="auto" />}
      <div className="border-b border-warn-line bg-warn-soft px-4 py-2 text-caption text-warn md:hidden">
        The editor works best on a larger screen — a laptop or desktop.
      </div>
      {/* ── Top bar ─────────────────────────────────────────────────────── */}
      <header className="flex min-w-0 items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <IconButton size="sm" label={data.home?.kind === 'social' ? 'Back to the plan' : 'Back to Videos'} href={data.home?.href ?? '/videos'}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m15 18-6-6 6-6" />
          </svg>
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="truncate text-subsection leading-tight text-ink" title={data.run.name}>
            {data.run.name}
          </p>
          <p className="truncate text-caption leading-tight tabular-nums text-ink-3">
            {segments.length} clips · {formatTime(duration)}
            {saveState !== 'idle' && <span className={saveState === 'saving' ? 'text-warn' : ''}> · {saveState === 'saving' ? 'Saving…' : 'Saved'}</span>}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <ToolButton
            title="Caption styling, in the Inspector"
            onClick={() => captionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            icon={<path d="M4 7V5h16v2M9 19h6M12 5v14" />}
          >
            Captions
          </ToolButton>
          <ToolButton
            title="A title held on screen for the whole ad"
            active={headline.trim() !== ''}
            onClick={() => {
              headlineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              headlineRef.current?.focus({ preventScroll: true });
            }}
            icon={<path d="M4 5h16M4 10h10M4 15h16M4 20h7" />}
          >
            Headline
          </ToolButton>
          <ToolButton
            title={assetsOpen ? 'Hide the Assets panel' : 'Show the Assets panel'}
            active={assetsOpen}
            onClick={() => setAssetsOpen((o) => !o)}
            icon={
              <>
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
              </>
            }
          >
            Assets
          </ToolButton>
          <Button size="sm" variant="accent" className="ml-1" onClick={() => openGenerate(selected ? 'regenerate' : 'new')}>
            ✦ Generate
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ── Assets ────────────────────────────────────────────────────── */}
        {assetsOpen && (
        <aside className="flex w-[184px] shrink-0 flex-col border-r border-line bg-surface xl:w-[216px]">
          <div className="flex items-center justify-between gap-2 px-3 pb-1.5 pt-2.5">
            <span className="text-secondary font-semibold text-ink">Assets</span>
            <input
              ref={uploadRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void uploadClip(file);
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2"
              onClick={() => uploadRef.current?.click()}
              disabled={uploading}
              title="Add a video of your own as a spare clip — swap it onto the timeline with Replace"
            >
              {uploading ? 'Uploading…' : '+ Upload'}
            </Button>
          </div>
          {uploadError && (
            <p className="mx-2 mb-2 break-words rounded-control border border-danger-line bg-danger-soft px-2 py-1.5 text-caption text-danger">
              {uploadError}
            </p>
          )}
          <div className="px-2 pb-2">
            <div role="tablist" className="grid grid-cols-3 gap-0.5 rounded-control bg-subtle p-0.5">
              {(
                [
                  ['clips', 'Clips', segments.length],
                  ['voice', 'Voice', data.run.audioUrl ? 1 : 0],
                  ['music', 'Music', data.project.musicUrl ? 1 : 0],
                ] as const
              ).map(([k, label, n]) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  title={`${label} (${n})`}
                  className={`h-7 min-w-0 truncate rounded-md px-1 text-caption ${
                    tab === k ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  {label}
                  <span className="ml-1 hidden tabular-nums text-ink-4 xl:inline">{n}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {tab === 'clips' && (
              <div className="grid grid-cols-2 gap-1.5">
                {segments.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => {
                      setSelectedId(s.id);
                      // Through seek(), never setPlayhead: seek also moves the
                      // audio master. Setting the playhead alone left the audio
                      // where it was, so Play snapped straight back to it.
                      seek(s.startS);
                    }}
                    className={`min-w-0 overflow-hidden rounded-control border-2 bg-surface text-left ${
                      selectedId === s.id ? 'border-accent' : 'border-transparent hover:border-line-strong'
                    }`}
                  >
                    <span className="block aspect-[9/16] overflow-hidden rounded-[7px]">
                      <ClipThumb url={s.frameUrl ?? s.videoUrl} label={s.key} />
                    </span>
                    <span className="flex items-baseline justify-between gap-1 px-1 pb-1 pt-0.5 text-[11px] tabular-nums text-ink-2">
                      <span className="truncate">Segment {s.index + 1}</span>
                      <span className="shrink-0 text-ink-3">{s.genLength}s</span>
                    </span>
                  </button>
                ))}
                {data.assets.map((a) => {
                  // Spare clips have no slot on the timeline; the only thing to
                  // do with one is put it in a slot. Clicking opens Replace with
                  // it picked, aimed at the selected clip — or the one under the
                  // playhead when nothing is selected.
                  const ready = Boolean(a.videoUrl);
                  const failed = a.state === 'failed';
                  return (
                    <button
                      key={a.id}
                      disabled={!ready}
                      onClick={() => {
                        if (!selected && activeSegment) setSelectedId(activeSegment.id);
                        openGenerate('replace', a.id);
                      }}
                      title={
                        ready
                          ? `Swap “${a.label}” into ${selected ? `Segment ${selected.index + 1}` : 'the clip under the playhead'}`
                          : failed
                            ? (a.error ?? 'Generation failed')
                            : 'Still generating'
                      }
                      className={`relative min-w-0 overflow-hidden rounded-control border border-dashed bg-surface text-left ${
                        failed ? 'border-danger-line' : 'border-line-strong enabled:hover:border-accent'
                      }`}
                    >
                      <span className="block aspect-[9/16]">
                        <ClipThumb url={a.frameUrl ?? a.videoUrl} label={a.label} />
                      </span>
                      {!ready && (
                        <span
                          className={`absolute inset-x-1 top-1 truncate rounded px-1 py-0.5 text-center text-[11px] font-medium ${
                            failed ? 'bg-danger text-white' : 'bg-black/60 text-white'
                          }`}
                        >
                          {failed ? 'Failed' : 'Generating…'}
                        </span>
                      )}
                      <span className="block truncate px-1 pb-1 pt-0.5 text-[11px] text-accent">
                        {a.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {tab === 'voice' && (
              <p className="px-1 text-caption text-ink-3">
                {data.run.audioUrl
                  ? `Audio master · ${duration.toFixed(2)}s. This is the source of truth for every clip boundary and every caption.`
                  : 'No audio master yet.'}
              </p>
            )}
            {tab === 'music' && (
              <MusicPanel runId={runId} musicUrl={data.project.musicUrl} volume={data.project.musicVolume ?? null} onChange={() => void load()} />
            )}
          </div>
        </aside>
        )}

        {/* ── Canvas ────────────────────────────────────────────────────── */}
        <section className="flex min-w-0 flex-1 flex-col bg-subtle">
          <div className="flex items-center justify-between gap-2 px-4 py-2 text-caption text-ink-3">
            <span>Canvas</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSafeZone((v) => !v)}
                aria-pressed={showSafeZone}
                title="Show the area the platform's own buttons and text cover (TikTok, Reels, Shorts)"
                className={`h-6 rounded-md border px-2 text-caption ${
                  showSafeZone ? 'border-accent-line bg-accent-soft font-medium text-accent' : 'border-line bg-surface text-ink-2 hover:bg-subtle'
                }`}
              >
                Safe zone
              </button>
              <Badge>{data.run.aspectRatio}</Badge>
            </div>
          </div>

          <div className="grid min-h-0 flex-1 place-items-center px-4">
            <div
              className={`relative h-full max-h-full max-w-full overflow-hidden rounded-control bg-black shadow-card [container-type:size] ${
                ASPECT_CLASS[data.run.aspectRatio] ?? 'aspect-[9/16]'
              }`}
              data-no-overflow-check
            >
              <CanvasClip segment={activeSegment} playhead={playhead} playing={playing} rate={rate} />
              {showSafeZone && (
                // The platform UI's area, shaded; the export keeps preset text inside the clear box.
                <div
                  className="pointer-events-none absolute border border-dashed border-white/70 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
                  style={{ left: pct(zone.left), right: pct(zone.right), top: pct(zone.top), bottom: pct(zone.bottom) }}
                  aria-hidden
                />
              )}
              {headline.trim() && (
                // Mirrors the export's "Head" style: caption look at 80% size,
                // top centre, at the top of the safe zone (lib/render/captions.ts).
                <div
                  className="pointer-events-none absolute grid place-items-center text-center"
                  style={{ top: pct(zone.top), left: pct(zone.left), right: pct(zone.right) }}
                >
                  <span style={captionCss(style, 0.8)}>{headline.trim()}</span>
                </div>
              )}
              {activeSegment?.overlayText && activeSegment.overlayStyle?.look === 'social' && (
                // Mirrors the export's "Social" style (lib/render/captions.ts):
                // centred on the measured line, at the measured letter height,
                // sized against the canvas height (cqh). Keyed on the text, so
                // the same caption across a cut does not fade out and back in.
                // The part of the text showing at the playhead (measured in/out and "A → B" splits, as the export).
                (() => {
                  const part = overlayParts(activeSegment.startS, activeSegment.endS, activeSegment.overlayText, activeSegment.overlayStyle).find((p) => playhead >= p.start && playhead < p.end);
                  return part ? (
                    <SocialOverlay
                      key={part.text}
                      text={part.text}
                      overlayStyle={activeSegment.overlayStyle}
                      captionStyle={style.overlayLook === 'caption' ? style : undefined}
                    />
                  ) : null;
                })()
              )}
              {activeSegment?.overlayText && activeSegment.overlayStyle?.look !== 'social' && (
                // Mirrors the export's "Overlay" style: caption look at 125%,
                // a line above the captions — or where the reference shot had it
                // (top of the safe zone / middle; small 50%, large 140%) (lib/render/captions.ts).
                <div
                  className={`pointer-events-none absolute grid place-items-center text-center ${
                    activeSegment.overlayStyle?.position === 'middle' ? 'top-1/2 -translate-y-1/2' : ''
                  }`}
                  style={{
                    left: pct(zone.left),
                    right: pct(zone.right),
                    ...(activeSegment.overlayStyle?.position === 'top'
                      ? { top: pct(Math.max(0.085, zone.top)) }
                      : activeSegment.overlayStyle?.position === 'middle'
                        ? {}
                        : { bottom: pct(zone.bottom + 0.08) }),
                  }}
                >
                  <span
                    key={activeSegment.id}
                    style={{
                      ...captionCss(style, 1.25 * ({ small: 0.5, medium: 1, large: 1.4 } as const)[activeSegment.overlayStyle?.size ?? 'medium']),
                      ...captionAnimation('fade'),
                      whiteSpace: 'pre-line',
                      ...(activeSegment.overlayStyle?.colour ? { color: activeSegment.overlayStyle.colour } : {}),
                    }}
                  >
                    {displayText(activeSegment.overlayText)}
                  </span>
                </div>
              )}
              {activeWord && (
                <div
                  className={`pointer-events-none absolute grid place-items-center ${typeof style.y === 'number' ? 'inset-x-0 px-4' : ''}`}
                  // Where the reference's captions sat, when the style was copied from one; else bottom of the safe zone.
                  style={
                    typeof style.y === 'number'
                      ? { top: `${style.y * 100}%`, transform: 'translateY(-50%)' }
                      : { bottom: pct(zone.bottom), left: pct(zone.left), right: pct(zone.right) }
                  }
                >
                  <span
                    // Keyed per caption: a new element each time, so the animation
                    // replays on every caption as it does in the export.
                    key={`${activeWord.start}-${style.animation}`}
                    style={{
                      ...captionCss(style),
                      ...captionAnimation(style.animation, style.inMs),
                      ...(typeof style.height === 'number' ? { fontSize: `${(style.height / CAP_HEIGHT_PER_EM) * 100}cqh` } : {}),
                      textAlign: 'center',
                    }}
                  >
                    {activeWord.word}
                  </span>
                </div>
              )}
              {activeSegment && (
                <span className="absolute left-2 top-2 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] text-white">
                  Segment {activeSegment.index + 1}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-ink-2">
            <IconButton size="sm" label="Go to start" onClick={() => seek(0)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M6 5h2v14H6zM20 5.5v13a1 1 0 0 1-1.5.86L9 13.5v-3l9.5-5.86A1 1 0 0 1 20 5.5z" />
              </svg>
            </IconButton>
            <button
              aria-label={playing ? 'Pause' : 'Play'}
              title={playing ? 'Pause' : 'Play'}
              onClick={() => {
                // Play from the very end does nothing — the audio has already
                // ended, so it stops on the next frame. Every player restarts
                // instead, and that is what anyone pressing Play there wants.
                if (!playing && duration > 0 && playhead >= duration - 0.05) seek(0);
                setPlaying((p) => !p);
              }}
              className="grid size-10 place-items-center rounded-full bg-ink text-white shadow-card hover:bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 4.5v15a1 1 0 0 0 1.5.86l11-7.5a1 1 0 0 0 0-1.72l-11-7.5A1 1 0 0 0 8 4.5z" />}
              </svg>
            </button>
            <IconButton size="sm" label="Go to end" onClick={() => seek(duration)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M16 5h2v14h-2zM4 5.5v13a1 1 0 0 0 1.5.86L15 13.5v-3L5.5 4.64A1 1 0 0 0 4 5.5z" />
              </svg>
            </IconButton>
            <span className="ml-1 text-caption tabular-nums text-ink-3">
              {/* Shown in finished-video time: what the viewer will see. */}
              {formatTime(atSpeed(playhead, rate))} / {formatTime(atSpeed(duration, rate))}
            </span>
            <label className="flex items-center gap-1.5 text-caption text-ink-3" title="Speed of the whole ad — preview and export">
              Speed
              <UiSelect controlSize="sm" value={rate} onChange={(e) => void changeSpeed(Number(e.target.value))} className="w-[84px]">
                {PLAYBACK_SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}x
                  </option>
                ))}
              </UiSelect>
            </label>
            <Badge
              tone={hasRealAudio ? 'success' : 'warn'}
              title={
                hasRealAudio
                  ? 'Playing the real audio master — captions are aligned to it'
                  : 'No audio file: mock TTS. The clock is simulated and word timings are predicted, not measured.'
              }
            >
              {hasRealAudio ? '♪ Real audio' : '♪ Simulated'}
            </Badge>
          </div>
        </section>

        {/* ── Inspector ─────────────────────────────────────────────────── */}
        <aside className="w-[260px] shrink-0 overflow-y-auto border-l border-line bg-surface px-3 py-3 xl:w-[296px]">
          <p className="mb-3 text-secondary font-semibold text-ink">Inspector</p>

          {selected && (
            <div className="mb-5 space-y-2.5 rounded-control border border-line bg-canvas/60 p-3">
              <p className="text-secondary font-semibold text-ink">Segment {selected.index + 1}</p>
              <div className="flex flex-wrap gap-1">
                <Chip>{selected.state.replace(/_/g, ' ')}</Chip>
                <Chip>{selected.styleId}</Chip>
                <Chip>{selected.shotType}</Chip>
                {selected.characterKey && <Chip>{selected.characterKey}</Chip>}
                {selected.attempts > 0 && <Chip>{selected.attempts} rolls</Chip>}
                <ShotCostChip cost={data?.costs?.[selected.id]} billing={data?.prices.billing} />
              </div>
              <RepeatedFailure cost={data?.costs?.[selected.id]} />
              {(selected.sceneUrl || selected.fitToShot) && <VeoRiskNote seg={selected} />}
              {selected.error && (selected.state === 'needs_review' || selected.state === 'failed') && (
                <VendorErrorNote error={selected.error} />
              )}
              {selected.videoUrl ? (
                <QcNote qc={selected.qc} segmentId={selected.id} onReported={load} />
              ) : (
                selected.frameUrl && <FrameQcNote qc={selected.frameQc} hasEndFrame={Boolean(selected.endFrameUrl)} frameUrl={selected.frameUrl} endFrameUrl={selected.endFrameUrl} segmentId={selected.id} onReported={load} />
              )}
              <ClipTools
                key={`${selected.id}|${selected.videoUrl}`}
                seg={selected}
                editable
                busy={busyStates.includes(selected.state)}
                onChanged={load}
              />
              <div className="space-y-1.5">
                {busyStates.includes(selected.state) ? (
                  // Being made: stop it. The shot keeps what it had (lib/queue/editorOps.ts cancelSegmentJobs).
                  <Button
                    size="sm"
                    variant="danger"
                    className="w-full"
                    onClick={async () => {
                      const res = await fetch(`/api/segments/${selected.id}/cancel`, { method: 'POST' });
                      if (!res.ok) toast.error((await res.json().catch(() => ({}))).error ?? 'Could not cancel.');
                      await load();
                    }}
                  >
                    ■ Cancel generation
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" className="w-full" onClick={() => openGenerate('regenerate')}>
                    ✦ Fix this clip
                  </Button>
                )}
                {previous?.videoUrl && !busyStates.includes(selected.state) && data && (
                  // The last frame of the clip before becomes this shot's start:
                  // the cut continues the same set instead of jumping to a new one.
                  <Button
                    size="sm"
                    variant="secondary"
                    className="w-full"
                    onClick={async () => {
                      const cost = estimateRegen('video_only', selected.genLength as GenLength, data.prices, { copied: Boolean(selected.sceneUrl), needsEndFrame: selected.needsEndFrame });
                      if (
                        !(await confirmDialog({
                          title: 'Continue from the previous clip?',
                          message: `Start this shot from the last frame of segment ${previous.index + 1} and make a new clip. ${costLabel(cost, data.prices.billing)}`,
                          confirmLabel: 'Make clip',
                        }))
                      )
                        return;
                      const res = await fetch(`/api/segments/${selected.id}/generate`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ action: 'continue' }),
                      });
                      if (!res.ok) toast.error((await res.json().catch(() => ({}))).error ?? 'Could not start.');
                      await load();
                    }}
                    title="Use the last frame of the previous clip as this shot's starter frame"
                  >
                    ↪ Continue from previous clip
                  </Button>
                )}
              </div>
              <OverlayField
                key={selected.id}
                value={selected.overlayText ?? ''}
                onSave={async (text) => {
                  await fetch(`/api/segments/${selected.id}`, {
                    method: 'PATCH',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ overlayText: text }),
                  });
                  await load();
                }}
              />
            </div>
          )}

          <InspectorLabel>Headline</InspectorLabel>
          <div className="mb-5 flex gap-1.5">
            <input
              ref={headlineRef}
              value={headline}
              maxLength={HEADLINE_MAX_CHARS}
              placeholder="Add a headline…"
              onChange={(e) => commit({ headline: e.target.value })}
              className={`${CONTROL} ${CONTROL_SIZE.sm} min-w-0 flex-1`}
            />
            {headline && (
              <IconButton size="sm" label="Remove the headline" onClick={() => commit({ headline: '' })}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
              </IconButton>
            )}
          </div>

          {/* Word-by-word captions come from the voiceover's own timings, so
              there is nothing to generate — only how they look. */}
          <div ref={captionsRef} className="scroll-mt-3">
            <InspectorLabel>Captions</InspectorLabel>
            <p className="mb-2.5 text-caption text-ink-3">
              {words.length > 0
                ? 'Timed from the voiceover. Changes update the canvas and save with this project.'
                : // A Social clone keeps the reference's sound: no voiceover, so no word captions.
                  `No voiceover, so no word captions. These settings style the ${hasSocialText || segments.some((s) => s.overlayText) ? 'on-screen text and the ' : ''}Headline.`}
            </p>
            {hasSocialText && (
              // The copied text's look: the reference's until restyled here, then this style.
              <div className="mb-2.5 rounded-control border border-line bg-subtle px-2.5 py-2 text-caption text-ink-2">
                {style.overlayLook === 'caption' ? (
                  <>
                    <p>The on-screen text copied from the reference now uses these settings (same place and size).</p>
                    <button
                      type="button"
                      className="mt-1 font-medium text-accent hover:underline"
                      onClick={() => commit({ style: { ...style, overlayLook: undefined } })}
                    >
                      ↺ Back to the reference look
                    </button>
                  </>
                ) : (
                  <p>The on-screen text keeps the reference’s look. Change any setting below to restyle it.</p>
                )}
              </div>
            )}
          </div>

          <div className="mb-3 flex flex-wrap gap-1">
            {CAPTION_PRESETS.map((p) => {
              const on = JSON.stringify(p.style) === JSON.stringify({ ...style, overlayLook: undefined });
              return (
                <button
                  key={p.id}
                  onClick={() => commit({ style: restyled(p.style) })}
                  aria-pressed={on}
                  className={`h-7 max-w-full truncate rounded-md border px-2 text-caption ${
                    on ? 'border-accent-line bg-accent-soft font-medium text-accent' : 'border-line bg-surface text-ink-2 hover:bg-subtle'
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>

          <div className="grid gap-2 xl:grid-cols-2">
            <Select
              label="Font"
              value={style.font}
              options={CAPTION_FONTS}
              onChange={(v) => patch({ font: v as CaptionStyle['font'] })}
            />
            <Select
              label="Treatment"
              value={style.treatment}
              options={CAPTION_TREATMENTS}
              onChange={(v) =>
                patch({
                  treatment: v as CaptionStyle['treatment'],
                  ...treatmentColours(v as CaptionStyle['treatment']),
                })
              }
            />
            <Select
              label="Animation"
              value={style.animation}
              options={CAPTION_ANIMATIONS}
              onChange={(v) => patch({ animation: v as CaptionStyle['animation'] })}
            />
            <Select
              label="Case"
              value={style.case}
              options={CAPTION_CASES}
              onChange={(v) => patch({ case: v as CaptionStyle['case'] })}
            />
          </div>

          <InspectorLabel className="mt-4">Colours</InspectorLabel>
          <Segmented
            size="sm"
            className="mb-2 grid w-full grid-cols-3"
            value={colourTarget}
            onChange={setColourTarget}
            options={[
              { id: 'fill', label: 'Fill' },
              { id: 'outline', label: 'Outline' },
              { id: 'background', label: 'Background' },
            ]}
          />
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={`${colourTarget} colour`}
              value={normaliseHex(style[colourTarget])}
              onChange={(e) => patch({ [colourTarget]: e.target.value } as Partial<CaptionStyle>)}
              className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-line-strong bg-surface p-0.5"
            />
            <HexInput
              value={style[colourTarget]}
              onCommit={(hex) => patch({ [colourTarget]: hex } as Partial<CaptionStyle>)}
            />
          </div>

          <Slider
            className="mt-3"
            label="Opacity"
            value={Math.round(style.opacity * 100)}
            min={0}
            max={100}
            onChange={(v) => patch({ opacity: v / 100 })}
            format={(v) => `${v}%`}
          />

          <Button size="sm" variant="ghost" className="mt-3 w-full" onClick={() => patch(treatmentColours(style.treatment))}>
            ⟲ Reset colours to treatment
          </Button>
        </aside>
      </div>

      {/* ── Export bar ────────────────────────────────────────────────────── */}
      <div className="shrink-0">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-line bg-surface px-3 py-2">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-3">
            {inFlight && data.waitingForWorker ? (
              <span
                className="flex min-w-0 items-center gap-1.5 rounded-md bg-warn-soft px-2 py-0.5 text-warn"
                title="The editor only queues work. A separate worker process runs it."
              >
                <span className="size-1.5 shrink-0 rounded-full bg-warn" />
                <span className="min-w-0">
                  Queued, but no worker is picking it up — see Settings › Worker
                </span>
              </span>
            ) : inFlight && (
              <span className="flex items-center gap-1.5 text-accent">
                <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                Generating on the worker…
              </span>
            )}
            <span className="min-w-0">
              {needsReview > 0
                ? `${needsReview} clip${needsReview === 1 ? '' : 's'} need review — fix them one at a time, not by re-running.`
                : 'All clips generated.'}
            </span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {exportState === 'failed' && (
              <Badge tone="danger" title={exportError ?? undefined} className="max-w-[280px] truncate">
                Export failed{exportError ? `: ${exportError}` : ''}
              </Badge>
            )}
            {exportUrl && exportOutdated && !downloadPending && !exporting && (
              <Badge tone="warn" title={outdatedBecause ?? 'Download renders the new version first'}>
                Changed since export
              </Badge>
            )}
            {canUpscale && (
              // Real-ESRGAN on this machine: sharper 1080p from 720p clips, a
              // few minutes per clip on an integrated GPU (lib/render/upscale.ts).
              <label
                title="Redraw each clip's detail on this machine before export. Free, but slow: about 2–3 seconds per frame."
                className="flex items-center gap-1.5 text-caption text-ink-2"
              >
                <input
                  type="checkbox"
                  checked={upscale}
                  disabled={exporting}
                  onChange={(e) => setUpscale(e.target.checked)}
                  className="size-4 accent-[var(--color-accent)]"
                />
                Sharpen (slow)
              </label>
            )}
            {/* Every export kept, and the same video in 4:5, 1:1, 16:9. */}
            <ExportsButton runId={runId} onCurrentChanged={() => void pollExport()} />
            <Menu
              label="Export options"
              up
              items={[
                {
                  label: exportState === 'queued' ? 'Queued…' : exportState === 'running' ? 'Rendering…' : exportUrl ? 'Re-export (no download)' : 'Export without downloading',
                  disabled: exporting,
                  onSelect: () => void startExport(),
                },
              ]}
            />
            {fileCurrent ? (
              <a href={exportUrl!} download={`${data ? fileBase(data.run.name) : fileName.current} ${exportSpeed ?? 1}x.mp4`} className={buttonClass('primary', 'sm')}>
                ⤓ Export MP4 ({exportSpeed ?? 1}x)
              </a>
            ) : (
              // Behind the editor (or never exported): render the ad as it is
              // now, and save the file the moment it is ready.
              <Button size="sm" variant="primary" onClick={() => void downloadLatest()} disabled={downloadPending} title={outdatedBecause ?? 'Renders the ad as it is now, then downloads it'}>
                {downloadPending ? (
                  <>
                    <Spinner size={12} /> Rendering… downloads when ready
                  </>
                ) : exporting ? (
                  '⤓ Download when ready'
                ) : (
                  `⤓ Export MP4 (${rate}x)`
                )}
              </Button>
            )}
          </span>
        </div>
        <Timeline
          segments={segments}
          words={words}
          duration={duration}
          playhead={playhead}
          zoom={zoom}
          selectedId={selectedId}
          onSeek={seek}
          onSelect={(id) => {
            // As a clip in Assets: selected and played from its start, so the canvas shows the clip picked
            // (selecting alone left the canvas on whatever clip was under the playhead).
            setSelectedId(id);
            const s = segments.find((x) => x.id === id);
            if (s) seek(s.startS);
          }}
          onZoom={setZoom}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onUndo={undo}
          onRedo={redo}
        />
      </div>

      {generateOpen && (
        <GenerateModal
          runId={runId}
          initialTab={generateTab}
          initialAssetId={generateAssetId}
          segment={selected}
          segments={segments}
          assets={data.assets}
          prices={data.prices}
          onClose={() => setGenerateOpen(false)}
          onDone={() => void load()}
        />
      )}
    </div>
  );
}

/**
 * The canvas plays the active segment's CLIP, locked to the voiceover.
 *
 * It used to draw one still per segment through ClipThumb — an <img>. Handed a
 * clip URL that renders as a broken-image icon, which is what the canvas showed
 * once runs held real mp4s; and even with a working still, pressing Play only
 * ever advanced the captions over a frozen frame. Nothing in the editor showed
 * the footage actually moving until it was exported.
 *
 * The audio master owns time (every clip boundary is cut from its word
 * timings), so the video follows it and never the other way round: it plays
 * and pauses with the transport, and is only nudged back into place when it
 * has drifted far enough to see. Muted — the clips carry no sound, and the
 * voiceover is its own element.
 */
function CanvasClip(props: {
  segment: EditorSegment | null;
  playhead: number;
  playing: boolean;
  /** The ad's speed: clips play at it too, so they stay with the voiceover. */
  rate: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const seg = props.segment;
  const src =
    seg?.videoUrl && !seg.videoUrl.startsWith('mock://') && isVideoUrl(seg.videoUrl)
      ? seg.videoUrl
      : null;
  // Where in this clip the voiceover currently is.
  const offset = seg ? Math.max(0, props.playhead - seg.startS) : 0;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.playbackRate = props.rate;
    if (props.playing) void el.play().catch(() => {});
    else el.pause();
  }, [props.playing, src, props.rate]);

  useEffect(() => {
    const el = ref.current;
    if (!el || el.readyState < 1) return;
    // Loose while playing, so the clip is not stuttered back every frame by a
    // clock that ticks in requestAnimationFrame steps; exact while paused, so
    // scrubbing lands on the frame under the playhead.
    const tolerance = props.playing ? 0.3 : 0.04;
    if (Math.abs(el.currentTime - offset) > tolerance) el.currentTime = offset;
  }, [offset, props.playing]);

  // No playable clip yet (still generating, failed, or mock): show the frame.
  if (!src) return <ClipThumb url={seg?.frameUrl ?? null} label={seg?.key} />;

  return (
    <video
      // A new element per clip, so switching segments can never flash the
      // previous clip's last frame at the new segment's start.
      key={src}
      ref={ref}
      src={src}
      poster={seg?.frameUrl ?? undefined}
      muted
      playsInline
      preload="auto"
      onLoadedMetadata={(e) => {
        e.currentTarget.currentTime = offset;
        e.currentTarget.playbackRate = props.rate;
        if (props.playing) void e.currentTarget.play().catch(() => {});
      }}
      className="h-full w-full object-cover"
    />
  );
}

/** A top-bar tool: a line icon and a word (the word hides on a narrow window). */
function ToolButton(props: {
  children: React.ReactNode;
  icon: React.ReactNode;
  onClick: () => void;
  title?: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      title={props.title}
      aria-label={typeof props.children === 'string' ? props.children : props.title}
      aria-pressed={props.active}
      className={`inline-flex h-8 items-center gap-1.5 rounded-control px-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus xl:px-2.5 ${
        props.active ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink'
      }`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
        {props.icon}
      </svg>
      <span className="hidden lg:inline">{props.children}</span>
    </button>
  );
}

function InspectorLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={`mb-1.5 text-caption font-semibold text-ink-2 ${className ?? ''}`}>{children}</p>;
}

function Select(props: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-caption text-ink-3">{props.label}</span>
      <UiSelect controlSize="sm" value={props.value} onChange={(e) => props.onChange(e.target.value)} className="w-full">
        {props.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </UiSelect>
    </label>
  );
}

/** <input type="color"> only accepts #rrggbb — everything else falls back. */
function normaliseHex(v: string): string {
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#ffffff';
}

/**
 * The one colour form the export renderer understands, or null.
 *
 * Accepts `#rgb` and `#rrggbb`, with or without the `#`, and returns
 * `#RRGGBB`. Anything else is refused rather than stored: the canvas draws a
 * caption with CSS, which happily renders `red` or `#f00`, while the renderer
 * only parses six hex digits and silently fell back to white — so the canvas
 * showed a red caption and the exported ad had a white one.
 */
function parseHex(input: string): string | null {
  const v = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v)) {
    return `#${v.split('').map((c) => c + c).join('')}`.toUpperCase();
  }
  if (/^[0-9a-f]{6}$/i.test(v)) return `#${v}`.toUpperCase();
  return null;
}

/**
 * A hex field that only ever commits a valid colour. While the text is not
 * one it is kept as a draft, flagged, and never saved — so what the canvas
 * shows and what the export renders cannot diverge.
 */
function HexInput(props: { value: string; onCommit: (hex: string) => void }) {
  const [draft, setDraft] = useState(props.value);
  const [lastValue, setLastValue] = useState(props.value);
  // Follow the saved value when it changes from elsewhere (the colour picker,
  // a preset, switching Fill/Outline/Background) — derived during render, not
  // in an effect. Skipped when the new value is just our own draft, normalised,
  // or typing "#ff0000" would be rewritten to "#FF0000" mid-keystroke.
  if (props.value !== lastValue) {
    setLastValue(props.value);
    if (parseHex(draft) !== props.value) setDraft(props.value);
  }
  const valid = parseHex(draft) !== null;

  return (
    <input
      value={draft}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        // Only six digits commit while typing. Three are a valid shorthand too,
        // but they are also the first half of every six-digit colour: "#ff0" on
        // the way to "#ff0000" would commit yellow and overwrite the field.
        if (/^#?[0-9a-f]{6}$/i.test(v.trim())) props.onCommit(parseHex(v)!);
      }}
      onBlur={() => {
        const hex = parseHex(draft);
        if (hex) {
          props.onCommit(hex);
          setDraft(hex);
        } else {
          setDraft(props.value);
        }
      }}
      aria-invalid={!valid}
      title={valid ? undefined : 'Use a hex colour like #FFFFFF or #FFF'}
      className={`h-8 min-w-0 flex-1 rounded-control border px-2.5 font-mono text-caption text-ink outline-none focus:ring-4 focus:ring-focus ${
        valid ? 'border-line-strong bg-surface' : 'border-danger-line bg-danger-soft text-danger'
      }`}
    />
  );
}

/** On-screen text for one segment, saved on blur. Shown on the canvas and burned in at export. */
function OverlayField(props: { value: string; onSave: (text: string) => Promise<void> }) {
  const [text, setText] = useState(props.value);
  return (
    <label className="block">
      <span className="mb-1 block text-caption text-ink-3">On-screen text</span>
      <input
        value={text}
        maxLength={120}
        placeholder="None"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== props.value && void props.onSave(text)}
        className={`${CONTROL} ${CONTROL_SIZE.sm} w-full`}
      />
    </label>
  );
}

/** The run's name as a file name. The link reads it from the data: fileName (a ref) is set only after the first render. */
function fileBase(name: string): string {
  return name.replace(/[^\p{L}\p{N}\- ]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'ad';
}
