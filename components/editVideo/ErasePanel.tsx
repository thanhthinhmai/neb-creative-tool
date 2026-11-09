'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Card, Spinner, toast } from '@/components/ui';

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const duration = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : `about ${Math.round(s / 60)} min`);

/**
 * Draw boxes over what should go (a logo, a date stamp, an object) on a still
 * of the source; the app erases them from every shot (LaMa, frame by frame).
 * Boxes are kept as fractions of the frame, the same as the agent's erase_areas.
 */
export function ErasePanel(props: {
  id: string;
  shots: number;
  aspect: string | null;
  current: Area[];
  /** Seconds to erase one area from the whole edit. */
  perArea: number;
  running: boolean;
  onRun: (areas: Area[]) => void;
  onClose: () => void;
}) {
  const { id, shots, current, perArea, running } = props;
  const [shot, setShot] = useState(1);
  const [still, setStill] = useState<{ shot: number; url: string } | null>(null);
  const [boxes, setBoxes] = useState<Area[]>(current);
  const [draft, setDraft] = useState<Area | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/video-edit/${id}/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'still', shot }) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('still'))))
      .then((j) => alive && setStill({ shot, url: j.url }))
      .catch(() => alive && toast('The frame could not be shown.', { tone: 'error' }));
    return () => {
      alive = false;
    };
  }, [id, shot]);

  const point = (e: React.PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
  };
  const boxFrom = (a: { x: number; y: number }, b: { x: number; y: number }): Area => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

  const changed = JSON.stringify(boxes) !== JSON.stringify(current);
  const wide = props.aspect === '16:9';

  return (
    <Card>
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-body font-medium text-ink">Erase an area</p>
            <p className="text-caption text-ink-3">Drag a box over the logo, date or object. It is erased from every shot, frame by frame, on this computer (free).</p>
          </div>
          <Button size="sm" variant="ghost" onClick={props.onClose} disabled={running}>
            Close
          </Button>
        </div>

        <div
          ref={frame}
          className={`relative mx-auto touch-none select-none overflow-hidden rounded-control bg-black ${wide ? 'aspect-video w-full' : props.aspect === '1:1' ? 'aspect-square w-full' : 'aspect-[9/16] h-[60vh] max-w-full'} ${running ? 'pointer-events-none opacity-70' : 'cursor-crosshair'}`}
          onPointerDown={(e) => {
            if (boxes.length >= 6) return toast('At most 6 areas.', { tone: 'error' });
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            start.current = point(e);
            setDraft({ ...start.current, w: 0, h: 0 });
          }}
          onPointerMove={(e) => start.current && setDraft(boxFrom(start.current, point(e)))}
          onPointerUp={(e) => {
            if (!start.current) return;
            const b = boxFrom(start.current, point(e));
            start.current = null;
            setDraft(null);
            if (b.w >= 0.01 && b.h >= 0.005) setBoxes((x) => [...x, b]);
          }}
        >
          {still?.shot === shot ? <img src={still.url} alt="" draggable={false} className="size-full object-fill" /> : <div className="flex size-full items-center justify-center"><Spinner /></div>}
          {[...boxes, ...(draft ? [draft] : [])].map((b, i) => (
            <div
              key={i}
              className="absolute border-2 border-red-500 bg-red-500/25"
              style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
            >
              {i < boxes.length && (
                <button
                  type="button"
                  aria-label={`Remove area ${i + 1}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setBoxes((x) => x.filter((_, k) => k !== i))}
                  className="absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-full bg-red-600 text-caption font-bold leading-none text-white"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>

        {shots > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-ink-3">Frame from shot</span>
            {Array.from({ length: Math.min(shots, 12) }, (_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setShot(i + 1)}
                className={`rounded-full border px-2 py-0.5 text-caption tabular-nums ${shot === i + 1 ? 'border-accent bg-selected text-ink' : 'border-line text-ink-2 hover:bg-subtle'}`}
              >
                #{i + 1}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={running || !boxes.length || !changed} onClick={() => props.onRun(boxes)}>
            {running ? 'Erasing…' : boxes.length === 1 ? 'Erase 1 area' : `Erase ${boxes.length} areas`}
          </Button>
          {current.length > 0 && (
            <Button size="sm" variant="ghost" disabled={running} onClick={() => props.onRun([])}>
              Stop erasing
            </Button>
          )}
          {boxes.length > 0 && !running && (
            <Button size="sm" variant="ghost" onClick={() => setBoxes([])}>
              Clear boxes
            </Button>
          )}
          <span className="text-caption text-ink-3">{boxes.length ? `Takes up to ${duration(perArea * boxes.length)}; less when the picture stands still.` : 'No area yet.'}</span>
        </div>
        <p className="text-caption text-ink-3">For your own footage: an old logo, a date stamp, something in the way.</p>
      </div>
    </Card>
  );
}
