'use client';

import { useEffect, useRef } from 'react';
import { ClipThumb, type EditorSegment } from './shared';
import { IconButton } from '@/components/ui';

/**
 * Two tracks over one fixed time axis.
 *
 *   captions  — one block per WORD, straight from the audio master's timestamps
 *   clips     — one block per segment, at the boundaries the segmenter chose
 *
 * Neither track is draggable, and that is the point: the timeline is derived
 * from the voiceover, not authored. Editing here means swapping the pixels
 * inside a slot, never moving the slot.
 */
export function Timeline(props: {
  segments: EditorSegment[];
  words: { word: string; start: number; end: number }[];
  duration: number;
  playhead: number;
  zoom: number;
  selectedId: string | null;
  onSeek: (t: number) => void;
  onSelect: (id: string) => void;
  onZoom: (px: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { segments, words, duration, playhead, zoom } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const width = Math.max(320, duration * zoom);

  // Keep the playhead in view. Past the edge of the visible track it jumps the
  // view so the playhead sits a quarter of the way in, rather than dragging the
  // view every frame — which would fight anyone scrolling to look ahead while
  // paused, and make the whole track shimmer while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const x = playhead * zoom;
    const left = el.scrollLeft;
    const right = left + el.clientWidth;
    if (x < left || x > right - 24) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25);
    }
  }, [playhead, zoom]);

  function seekFromEvent(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = (e.clientX - rect.left) / zoom;
    props.onSeek(Math.min(duration, Math.max(0, t)));
  }

  // A tick every 5s at default zoom; widen as you zoom out so labels never collide.
  const tickStep = zoom > 60 ? 1 : zoom > 26 ? 5 : zoom > 12 ? 10 : 30;
  const ticks: number[] = [];
  for (let t = 0; t <= duration; t += tickStep) ticks.push(t);

  return (
    <div className="border-t border-line bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-caption text-ink-3">
        <span className="flex items-center gap-0.5">
          <IconButton size="sm" label="Undo caption / headline change (Ctrl+Z)" onClick={props.onUndo} disabled={!props.canUndo}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
            </svg>
          </IconButton>
          <IconButton size="sm" label="Redo (Ctrl+Shift+Z)" onClick={props.onRedo} disabled={!props.canRedo}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m15 14 5-5-5-5" />
              <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
            </svg>
          </IconButton>
        </span>
        <label className="flex items-center gap-2" title="Zoom the timeline">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5M8 11h6M11 8v6" />
          </svg>
          <input
            type="range"
            min={6}
            max={120}
            value={zoom}
            aria-label="Zoom"
            onChange={(e) => props.onZoom(Number(e.target.value))}
            className="h-1 w-28 cursor-pointer accent-[var(--color-accent)]"
          />
          <span className="w-14 tabular-nums">{zoom}px/s</span>
        </label>
        <span className="ml-auto tabular-nums">
          {segments.length} clips · {duration.toFixed(2)}s
        </span>
      </div>

      <div ref={scrollRef} className="overflow-x-auto">
        <div style={{ width }} className="relative select-none">
          {/* Ruler */}
          <div
            onClick={seekFromEvent}
            className="relative h-6 cursor-pointer border-b border-line bg-canvas"
          >
            {ticks.map((t) => (
              <span
                key={t}
                style={{ left: t * zoom }}
                className="absolute top-0 whitespace-nowrap border-l border-line-strong pl-1 text-[11px] leading-6 tabular-nums text-ink-3"
              >
                {Math.floor(t / 60)}:{String(Math.floor(t % 60)).padStart(2, '0')}
              </span>
            ))}
          </div>

          {/* Caption track — one block per word */}
          <div
            onClick={seekFromEvent}
            className="relative h-8 cursor-pointer border-b border-line bg-canvas"
          >
            {words.map((w, i) => {
              const left = w.start * zoom;
              const wWidth = Math.max(2, (w.end - w.start) * zoom);
              const active = playhead >= w.start && playhead < w.end;
              return (
                <span
                  key={i}
                  style={{ left, width: wWidth }}
                  title={w.word}
                  className={`absolute top-1 h-6 truncate rounded-[4px] border px-1 text-[11px] leading-[22px] ${
                    active
                      ? 'border-accent bg-accent text-white'
                      : 'border-line bg-surface text-ink-2'
                  }`}
                >
                  {wWidth > 22 ? w.word : ''}
                </span>
              );
            })}
          </div>

          {/* Clip track */}
          <div className="relative h-[68px] bg-subtle">
            {segments.map((s) => {
              const left = s.startS * zoom;
              const w = Math.max(4, (s.endS - s.startS) * zoom);
              const selected = props.selectedId === s.id;
              const bad = s.state === 'needs_review' || s.state === 'failed';
              return (
                <button
                  key={s.id}
                  onClick={() => props.onSelect(s.id)}
                  onDoubleClick={() => props.onSeek(s.startS)}
                  style={{ left, width: w }}
                  className={`absolute top-1.5 h-14 overflow-hidden rounded-md border-2 text-left ${
                    selected
                      ? 'border-accent'
                      : bad
                        ? 'border-warn'
                        : 'border-transparent hover:border-line-strong'
                  }`}
                >
                  <ClipThumb url={s.frameUrl ?? s.videoUrl} label={s.key} />
                  <span title={`Segment ${s.index + 1} · ${(s.endS - s.startS).toFixed(1)}s`} className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-px text-[11px] tabular-nums text-white">
                    {w > 110 ? `Segment ${s.index + 1} · ${(s.endS - s.startS).toFixed(1)}s` : w > 28 ? s.index + 1 : ''}
                  </span>
                  {bad && (
                    <span title="Needs review" className="absolute right-0.5 top-0.5 grid size-4 place-items-center rounded-full bg-warn text-[11px] font-bold leading-none text-white">
                      !
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Playhead */}
          <div
            style={{ left: playhead * zoom }}
            className="pointer-events-none absolute top-0 z-10 h-full w-0.5 -translate-x-1/2 bg-accent"
          >
            <span className="absolute -left-[3px] top-0 size-2 rounded-full bg-accent" />
          </div>
        </div>
      </div>
    </div>
  );
}
