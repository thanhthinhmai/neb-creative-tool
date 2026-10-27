'use client';

import { useState } from 'react';
import type { ClipVersion } from '@/lib/social/clipQcTypes';
import { buttonClass, confirmDialog, CONTROL, CONTROL_SIZE } from '@/components/ui';
import type { ClipPost } from '@/lib/social/templateTypes';

/**
 * A shot's clip, edited and versioned without generating anything:
 *
 *   Clip edit       the stretch of the vendor's clip kept, a push in, a fade,
 *                   a smoother slow-down — cut again from the vendor's clip,
 *                   previewed first (lib/queue/editorOps.ts editClip). A
 *                   copied Social shot squeezes the whole clip into the shot;
 *                   a script-ad shot plays it in real time from 0s, so there
 *                   the edit is mostly "start later" (the good stretch of
 *                   Veo's 8s is often not its first seconds).
 *   Earlier clips   every clip the shot had, with the frames and motion that
 *                   made it and its check, and Restore.
 *
 * Both are local ffmpeg: free and immediate.
 */
export function ClipTools(props: {
  seg: {
    id: string;
    startS: number;
    endS: number;
    genLength: number;
    generatedSeconds?: number | null;
    videoUrl: string | null;
    rawVideoUrl?: string | null;
    post?: ClipPost | null;
    videoHistory?: ClipVersion[] | null;
    qc?: unknown;
    sceneUrl?: string | null;
    fitToShot?: boolean;
  };
  editable: boolean;
  busy?: boolean;
  onChanged: () => void | Promise<void>;
  className?: string;
}) {
  const s = props.seg;
  const rawSeconds = s.generatedSeconds || s.genLength;
  const shotSeconds = s.endS - s.startS;
  // Copied Social shot: the whole clip squeezed in. Script ad: real time from the start.
  const squeezed = Boolean(s.sceneUrl || s.fitToShot);
  const natural = squeezed ? rawSeconds : Math.min(rawSeconds, shotSeconds);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(() => fromPost(s.post, natural));
  const [preview, setPreview] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = async (action: string, extra: object): Promise<{ videoUrl?: string } | null> => {
    setWorking(action);
    setError(null);
    try {
      const res = await fetch(`/api/segments/${s.id}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      return body;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setWorking(null);
    }
  };

  const post = toPost(form, rawSeconds, squeezed ? null : natural);
  const kept = (form.toS ?? rawSeconds) - (form.fromS ?? 0);
  const speed = kept > 0 ? kept / shotSeconds : 0;
  const disabled = props.busy || working !== null || !props.editable;
  const history = s.videoHistory ?? [];
  if (!s.videoUrl && !history.length) return null;

  return (
    <div className={`space-y-2 text-secondary text-ink-2 ${props.className ?? ''}`}>
      {s.videoUrl && (
        <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} className="group">
          <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1.5 text-caption font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
            ✂ Clip edit (free)
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden className="transition-transform group-open:rotate-180">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          {!s.rawVideoUrl ? (
            <p className="mt-2 text-caption text-ink-3">
              This clip was made before the original was kept, so it cannot be cut again. Regenerate it once and it can be edited here.
            </p>
          ) : (
            <div className="mt-2 space-y-3 rounded-control border border-line bg-canvas/60 p-3">
              <p className="text-caption text-ink-3">
                Cut from the {rawSeconds.toFixed(1)}s clip the video model made, played in this shot&apos;s {shotSeconds.toFixed(2)}s
                {speed > 0 && <> — {Math.abs(speed - 1) < 0.02 ? 'real time' : speed >= 1 ? `${speed.toFixed(2)}× faster` : `${(1 / speed).toFixed(2)}× slower`}</>}.
                {!squeezed && " Move \"Use from\" to start on a better moment; \"Use to\" at from + the shot's length keeps real time."}
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Num label="Use from (s)" value={form.fromS} max={rawSeconds} step={0.1} onChange={(v) =>
                    // Script ad: the end follows the start, so the clip stays in real time.
                    setForm({ ...form, fromS: v, ...(squeezed ? {} : { toS: +Math.min(rawSeconds, (v ?? 0) + shotSeconds).toFixed(2) }) })
                  }
                  disabled={disabled}
                />
                <Num label="Use to (s)" value={form.toS} max={rawSeconds} step={0.1} onChange={(v) => setForm({ ...form, toS: v })} disabled={disabled} />
                <Num label="Push in (%)" value={form.pushIn} max={50} step={1} onChange={(v) => setForm({ ...form, pushIn: v })} disabled={disabled} />
                <Num label="Fade out (s)" value={form.fadeOutS} max={3} step={0.1} onChange={(v) => setForm({ ...form, fadeOutS: v })} disabled={disabled} />
              </div>
              <label className="flex items-start gap-2 text-caption">
                <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={form.interpolate} disabled={disabled} onChange={(e) => setForm({ ...form, interpolate: e.target.checked })} />
                Smooth slow-down (new frames between the model&apos;s, when the stretch is played slower)
              </label>
              {squeezed && (
                <label className="flex items-start gap-2 text-caption">
                  <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={form.handheld} disabled={disabled} onChange={(e) => setForm({ ...form, handheld: e.target.checked })} />
                  Camera like the reference (its hand-held sway and drift put on this clip; zooms in a little so no border shows)
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <Btn
                  disabled={disabled}
                  onClick={async () => {
                    const r = await call('preview_clip', { post });
                    if (r?.videoUrl) setPreview(r.videoUrl);
                  }}
                >
                  {working === 'preview_clip' ? 'Cutting…' : '▶ Preview'}
                </Btn>
                <Btn
                  disabled={disabled}
                  onClick={async () => {
                    if (!(await call('edit_clip', { post }))) return;
                    setPreview(null);
                    await props.onChanged();
                  }}
                >
                  {working === 'edit_clip' ? 'Applying…' : '✓ Use this edit'}
                </Btn>
                <Btn disabled={disabled} onClick={() => { setForm(fromPost(null, natural)); setPreview(null); }}>
                  Reset
                </Btn>
                {!s.qc && (
                  <Btn
                    disabled={disabled}
                    onClick={async () => {
                      if (await call('recheck_clip', {})) await props.onChanged();
                    }}
                  >
                    {working === 'recheck_clip' ? 'Checking…' : 'Check this clip'}
                  </Btn>
                )}
              </div>
              {preview && (
                <div className="flex flex-wrap items-start gap-2">
                  <video src={preview} controls autoPlay loop muted playsInline className="h-[200px] max-w-full rounded-control bg-black" />
                  <video src={s.rawVideoUrl} controls muted playsInline className="h-[200px] max-w-full rounded-control bg-black opacity-80" title="The model's whole clip" />
                </div>
              )}
              {preview && <p className="text-caption text-ink-3">Left: the edit, as it will play. Right: the model&apos;s whole clip, to find the seconds.</p>}
            </div>
          )}
        </details>
      )}

      {history.length > 0 && (
        <details className="group/h">
          <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1 text-caption font-medium text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
            Earlier clips <span className="tabular-nums">({history.length})</span>
          </summary>
          <ul className="mt-2 space-y-2">
            {history.map((v, i) => (
              <li key={`${v.at}-${i}`} className="flex flex-wrap items-center gap-2.5">
                <video src={v.videoUrl} muted loop playsInline preload="metadata" className="h-16 w-9 shrink-0 rounded-md bg-black object-cover" onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} />
                <span className="min-w-0 flex-1 break-words text-caption text-ink-3">
                  Replaced by {v.replacedBy} · {new Date(v.at).toLocaleString()} · {verdict(v)}
                  {v.post && <span className="text-ink-3"> · edited</span>}
                  {v.motion && <span className="block truncate text-ink-3" title={v.motion}>{v.motion}</span>}
                </span>
                <a href={v.videoUrl} target="_blank" rel="noreferrer" className="text-caption font-medium text-accent hover:underline">
                  Open
                </a>
                {props.editable && (
                  <Btn
                    disabled={disabled}
                    onClick={async () => {
                      if (!(await confirmDialog({ title: 'Put this clip back?', message: 'With the frames and motion it was made from. The current clip is kept in this list.', confirmLabel: 'Put back' }))) return;
                      if (await call('restore_clip', { index: i })) await props.onChanged();
                    }}
                  >
                    Restore
                  </Btn>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && <p className="text-secondary text-danger">{error}</p>}
    </div>
  );
}

interface Form {
  fromS: number | null;
  toS: number | null;
  pushIn: number | null;
  fadeOutS: number | null;
  interpolate: boolean;
  handheld: boolean;
}

/** The form for a clip edit; `natural` is where the clip ends with no edit. */
function fromPost(post: ClipPost | null | undefined, natural: number): Form {
  return {
    fromS: post?.fromS ?? 0,
    toS: post?.toS ?? +natural.toFixed(2),
    pushIn: post?.pushIn ? Math.round(post.pushIn * 100) : 0,
    fadeOutS: post?.fadeOutS ?? 0,
    interpolate: Boolean(post?.interpolate),
    handheld: Boolean(post?.handheld),
  };
}

/** The edit to send; `realTime` (script ad) is the shot's length, which needs no edit when kept from 0s. */
function toPost(f: Form, rawSeconds: number, realTime: number | null): ClipPost | null {
  const p: ClipPost = {};
  if (realTime != null && !f.fromS && f.toS != null && Math.abs(f.toS - realTime) < 0.02 && !f.pushIn && !f.fadeOutS && !f.interpolate && !f.handheld) return null;
  if (f.fromS) p.fromS = f.fromS;
  if (f.toS != null && f.toS < rawSeconds - 0.02) p.toS = f.toS;
  if (f.pushIn) p.pushIn = f.pushIn / 100;
  if (f.fadeOutS) p.fadeOutS = f.fadeOutS;
  if (f.interpolate) p.interpolate = true;
  if (f.handheld) p.handheld = true;
  return Object.keys(p).length ? p : null;
}

function verdict(v: ClipVersion): string {
  return !v.qc ? 'not checked' : v.qc.verdict === 'pass' ? '✓ checked OK' : v.qc.verdict === 'warn' ? '⚠ worth a look' : '✕ problem found';
}

function Num(props: { label: string; value: number | null; max: number; step: number; onChange: (v: number | null) => void; disabled?: boolean }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-caption text-ink-3">{props.label}</span>
      <input
        type="number"
        min={0}
        max={props.max}
        step={props.step}
        value={props.value ?? ''}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value === '' ? null : Number(e.target.value))}
        className={`${CONTROL} ${CONTROL_SIZE.sm} w-full tabular-nums`}
      />
    </label>
  );
}

function Btn(props: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      className={buttonClass('secondary', 'sm')}
    >
      {props.children}
    </button>
  );
}
