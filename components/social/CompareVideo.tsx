'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Notice, Segmented } from '@/components/ui';
import type { CompareData } from '@/lib/social/compare';
import { referenceTime, shotAt, shotsFit } from '@/lib/social/compareSync';

type Sound = 'reference' | 'ours' | 'off';
const RATES = [1, 0.5, 0.25] as const;
/** The reference is put back in step when it is off by more than this. */
const DRIFT_S = 0.12;

/** "Compare with reference" on a finished video: both play together, shot by shot (lib/social/compareSync.ts). */
export function CompareButton({ data, editorHref }: { data: CompareData; editorHref: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Compare with reference
      </Button>
      <Modal open={open} onClose={close} title="Compare with reference" width={760}>
        {data.videoUrl ? (
          <Player data={data} videoUrl={data.videoUrl} />
        ) : (
          <Notice tone="info" title="Export the video first." action={<Button size="sm" href={editorHref}>Open in Editor</Button>}>
            The comparison plays your exported file next to the reference.
          </Notice>
        )}
      </Modal>
    </>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function Player({ data, videoUrl }: { data: CompareData; videoUrl: string }) {
  const ours = useRef<HTMLVideoElement>(null);
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<number>(1);
  const [sound, setSound] = useState<Sound>('ours');
  /** Seconds into our file, and its length. */
  const [t, setT] = useState(0);
  const [length, setLength] = useState(0);
  const [failed, setFailed] = useState(false);

  const speed = data.speed;
  const fits = length > 0 && shotsFit(data.shots, length, speed);
  // A timeline changed in the editor no longer matches the shots: both simply play from the start.
  const shots = useMemo(() => (length > 0 && !fits ? [] : data.shots), [length, fits, data.shots]);
  const at = shotAt(shots, t * speed);
  const noCounterpart = referenceTime(shots, t * speed) === null;

  /** Put the reference on the moment that belongs to ours. */
  const align = useCallback(
    (force: boolean) => {
      const a = ours.current;
      const b = ref.current;
      if (!a || !b) return;
      const want = referenceTime(shots, a.currentTime * speed);
      if (want === null) {
        if (!b.paused) b.pause();
        return;
      }
      const target = Number.isFinite(b.duration) ? Math.min(want, b.duration) : want;
      if (force || Math.abs(b.currentTime - target) > DRIFT_S) b.currentTime = target;
      if (!a.paused && b.paused && !b.ended) void b.play().catch(() => {});
    },
    [shots, speed],
  );

  useEffect(() => {
    if (ours.current) ours.current.playbackRate = rate;
    if (ref.current) ref.current.playbackRate = rate * speed;
  }, [rate, speed]);

  // While it plays, follow it frame by frame: timeupdate alone comes four times a second, too late at a cut.
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const a = ours.current;
      if (a) {
        setT(a.currentTime);
        // A seek still under way is not chased again: that would never let it land.
        if (!ref.current?.seeking) align(false);
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, align]);

  function seek(to: number) {
    const a = ours.current;
    if (!a) return;
    a.currentTime = to;
    setT(to);
    align(true);
  }

  async function toggle() {
    const a = ours.current;
    if (!a) return;
    if (!a.paused) {
      a.pause();
      return;
    }
    if (a.ended) seek(0);
    align(true);
    await a.play().catch(() => setFailed(true));
  }

  const box = 'aspect-[9/16] max-h-[52vh] w-full rounded-control bg-black object-contain';
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <figure className="min-w-0">
          <figcaption className="mb-1.5 text-secondary font-medium text-ink-2">Reference</figcaption>
          <div className="relative">
            <video ref={ref} src={data.referenceUrl} muted={sound !== 'reference'} playsInline preload="auto" className={box} onLoadedData={() => align(true)} onError={() => setFailed(true)} />
            {noCounterpart && (
              <p className="absolute inset-0 flex items-center justify-center rounded-control bg-black/80 p-3 text-center text-secondary text-white">This shot is not in the reference</p>
            )}
          </div>
        </figure>
        <figure className="min-w-0">
          <figcaption className="mb-1.5 text-secondary font-medium text-ink-2">Your video</figcaption>
          <video
            ref={ours}
            src={videoUrl}
            muted={sound !== 'ours'}
            playsInline
            preload="auto"
            className={box}
            onLoadedMetadata={(e) => setLength(e.currentTarget.duration)}
            onPlay={() => setPlaying(true)}
            onPause={() => {
              setPlaying(false);
              ref.current?.pause();
            }}
            onEnded={() => {
              setPlaying(false);
              ref.current?.pause();
            }}
            onError={() => setFailed(true)}
          />
        </figure>
      </div>

      <div className="flex items-center gap-3">
        <Button variant="primary" size="sm" onClick={() => void toggle()} data-autofocus>
          {playing ? 'Pause' : 'Play'}
        </Button>
        <input
          type="range"
          aria-label="Position"
          min={0}
          max={length || 1}
          step={0.01}
          value={Math.min(t, length || 1)}
          onChange={(e) => seek(Number(e.target.value))}
          className="min-w-0 flex-1 accent-accent"
        />
        <span className="shrink-0 text-caption tabular-nums text-ink-3">
          {clock(t)} / {clock(length)}
        </span>
      </div>

      {shots.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-caption text-ink-3">Shot</span>
          {shots.map((s, i) => (
            <Button key={i} size="sm" variant={i === at ? 'primary' : 'secondary'} aria-label={`Go to shot ${i + 1}`} aria-pressed={i === at} onClick={() => seek(s.startS / speed + 0.01)}>
              {i + 1}
            </Button>
          ))}
        </div>
      )}
      {length > 0 && !fits && <p className="text-caption text-ink-3">This video was changed in the editor, so the two play from the start and may drift apart.</p>}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="flex items-center gap-2 text-caption text-ink-3">
          Speed
          <Segmented size="sm" value={String(rate)} onChange={(v) => setRate(Number(v))} options={RATES.map((r) => ({ id: String(r), label: `${r}x` }))} />
        </span>
        <span className="flex items-center gap-2 text-caption text-ink-3">
          Sound
          <Segmented<Sound>
            size="sm"
            value={sound}
            onChange={setSound}
            options={[
              { id: 'ours', label: 'Yours' },
              { id: 'reference', label: 'Reference' },
              { id: 'off', label: 'Off' },
            ]}
          />
        </span>
      </div>
      {failed && <Notice tone="danger">One of the two videos could not be played. Reload the page and try again.</Notice>}
    </div>
  );
}
