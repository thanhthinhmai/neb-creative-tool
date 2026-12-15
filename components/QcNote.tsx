'use client';

import { useRef, useState } from 'react';
import { FRAME_QC_LABEL, QC_LABEL, type Box, type ClipQc, type FrameQc, type PromptSuggestion } from '@/lib/social/clipQcTypes';
import { buttonClass, Textarea } from '@/components/ui';
import { offeredModel, type ModelOption } from '@/components/ModelPicker';

/**
 * What the automatic checks found (lib/social/clipQc.ts), with the fixes as
 * buttons. The checks only report: nothing is redrawn or regenerated until the
 * user presses one of these.
 */

const tone = (verdict: 'pass' | 'warn' | 'fail') =>
  verdict === 'fail' ? 'border-danger-line bg-danger-soft text-danger' : 'border-warn-line bg-warn-soft text-warn';

const button = buttonClass('secondary', 'sm', 'max-w-full whitespace-normal text-left leading-tight');

export function FrameQcNote(props: {
  qc: FrameQc | null | undefined;
  hasEndFrame?: boolean;
  busy?: boolean;
  onZoomOut?: (frame: 'start' | 'end') => void;
  onCropIn?: (frame: 'start' | 'end') => void;
  /** The shot's Redraw frame, offered here when only a redraw can fix it. */
  onRedraw?: () => void;
  onEditSuggestion?: () => void;
  onApplySuggestion?: () => void;
  /** Offers "Report a problem the check missed" for this shot (lib/social/qcMisses.ts). */
  segmentId?: string;
  onReported?: () => void;
  /** The frames, so a problem can be boxed on them when it is reported. */
  frameUrl?: string | null;
  endFrameUrl?: string | null;
  /** The image model for the next Redraw (ModelChoice); it goes with onRedraw / onApplySuggestion. */
  model?: ModelPick;
  className?: string;
}) {
  const { qc } = props;
  const report = props.segmentId ? (
    <ReportMiss segmentId={props.segmentId} stage="frame" busy={props.busy} onDone={props.onReported} frames={{ start: props.frameUrl ?? null, end: props.endFrameUrl ?? null }} />
  ) : null;
  // Not checked (the check is off or still running): the user can still box what they see.
  if (!qc) return report ? <div className={props.className}>{report}</div> : null;
  if (qc.verdict === 'pass' && !qc.error) {
    return (
      <div className={props.className}>
        <p className="text-caption text-success">
          ✓ Frame checked: matches the reference and the product{qc.fixNote ? ` — ${qc.fixNote}` : ''}
        </p>
        {report}
      </div>
    );
  }
  // Which fix fits each frame. Zoom out only makes the product smaller, and it
  // redraws the whole picture: offered only for a frame that is too close and
  // has nothing else severe (a zoom cannot fix a wrong patch, and each one
  // invents what comes into view). Too far: crop in on our own pixels.
  const fixes = (['start', 'end'] as const).map((f) => {
    const framing = qc.issues.find((i) => i.kind === 'framing' && i.frame === f);
    const otherSevere = qc.issues.some((i) => i.frame === f && i.kind !== 'framing' && i.severity === 'severe');
    return {
      frame: f,
      zoomOut: framing?.direction === 'too_close' && !otherSevere,
      minor: framing?.severity === 'minor',
      cropIn: framing?.direction === 'too_far' && Boolean(framing.box && framing.referenceBox) && !otherSevere,
      redraw: otherSevere,
    };
  });
  const zoom = fixes.filter((x) => x.zoomOut).map((x) => x.frame);
  const crop = fixes.filter((x) => x.cropIn).map((x) => x.frame);
  const redraw = fixes.filter((x) => x.redraw).map((x) => x.frame);
  const name = (f: 'start' | 'end') => (props.hasEndFrame ? `${f} frame` : 'frame');
  return (
    <div className={`break-words rounded-control border px-3 py-2 text-secondary ${tone(qc.verdict)} ${props.className ?? ''}`}>
      <p className="font-semibold">
        {qc.verdict === 'fail' ? '✕ Frame check: problem found — fix before approving' : '⚠ Frame check: worth a look'}
      </p>
      {qc.fixNote && <p className="mt-0.5 font-medium">↳ {qc.fixNote}</p>}
      {qc.issues.length > 0 && (
        <ul className="mt-1 space-y-1">
          {qc.issues.map((i, k) => (
            <li key={k}>
              {i.severity === 'severe' ? '●' : '○'} {props.hasEndFrame && <span className="opacity-60">{i.frame} frame · </span>}
              {FRAME_QC_LABEL[i.kind] ?? i.kind}: {i.note}
            </li>
          ))}
        </ul>
      )}
      {qc.error && <p className="mt-0.5 opacity-70">The check did not finish: {qc.error.slice(0, 160)}</p>}
      {((props.onZoomOut && zoom.length > 0) || (props.onCropIn && crop.length > 0)) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {props.onZoomOut &&
            zoom.map((f) => (
              <button key={'z' + f} disabled={props.busy} onClick={() => props.onZoomOut!(f)} className={button}>
                ⤢ Zoom out {name(f)}{fixes.find((x) => x.frame === f)?.minor ? ' (optional — only slightly close)' : ''}
              </button>
            ))}
          {props.onCropIn &&
            crop.map((f) => (
              <button key={'c' + f} disabled={props.busy} onClick={() => props.onCropIn!(f)} className={button}>
                ⤡ Crop in {name(f)} · free
              </button>
            ))}
        </div>
      )}
      {redraw.length > 0 && (
        <div className="mt-2 rounded-control border border-current/20 bg-white/70 px-3 py-2">
          <p className="font-medium">
            Next step: Redraw frame{(qc.suggestion?.picture || qc.suggestion?.endPicture) && !qc.suggestion.appliedAt ? ' with the suggested prompt (below)' : ''}
          </p>
          <p className="mt-0.5 opacity-80">
            {redraw.map(name).join(' and ')} {redraw.length > 1 ? 'have' : 'has'} a design or set error that Zoom out and Crop in cannot fix. Redraw draws{' '}
            {props.hasEndFrame ? 'both the start and the end frame' : 'the frame'} again from the reference
            {props.hasEndFrame ? ' frames' : ' frame'} and the product photos ({props.hasEndFrame ? '2 images' : '1 image'}); then the check runs again.
          </p>
          {props.model && (props.onRedraw || props.onApplySuggestion) && <ModelChoice kind="image" {...props.model} disabled={props.busy} />}
          {props.onRedraw && !((qc.suggestion?.picture || qc.suggestion?.endPicture) && !qc.suggestion.appliedAt) && (
            <button disabled={props.busy} onClick={props.onRedraw} className={button + " mt-2"}>
              ↻ Redraw frame
            </button>
          )}
        </div>
      )}
      {qc.suggestion && (
        <SuggestionBox
          suggestion={qc.suggestion}
          busy={props.busy}
          onEdit={props.onEditSuggestion}
          onApply={props.onApplySuggestion}
          applyLabel={qc.suggestion.picture || qc.suggestion.endPicture ? "Use it and Redraw frame" : "Save this Motion and check again"}
        />
      )}
      <p className="mt-2 text-caption opacity-80">Nothing is redrawn until you choose a fix.</p>
      {report}
    </div>
  );
}

export function QcNote(props: {
  qc: ClipQc | null | undefined;
  busy?: boolean;
  onRegenerate?: () => void;
  onApplySuggestion?: () => void;
  /** Offers "Report a problem the check missed" for this shot (lib/social/qcMisses.ts). */
  segmentId?: string;
  onReported?: () => void;
  /** The video model for the next Regenerate (ModelChoice); it goes with onRegenerate / onApplySuggestion. */
  model?: ModelPick;
  className?: string;
}) {
  const { qc } = props;
  if (!qc) return null;
  const report = props.segmentId ? <ReportMiss segmentId={props.segmentId} stage="clip" busy={props.busy} onDone={props.onReported} /> : null;
  if (qc.verdict === 'pass' && !qc.error) {
    return (
      <div className={props.className}>
        <p className="text-caption text-success">✓ Clip checked: no problems found</p>
        {report}
      </div>
    );
  }
  return (
    <div className={`break-words rounded-control border px-3 py-2 text-secondary ${tone(qc.verdict)} ${props.className ?? ''}`}>
      <p className="font-semibold">{qc.verdict === 'fail' ? '✕ Clip check: serious problem found' : '⚠ Clip check: worth a look'}</p>
      {qc.issues.length > 0 && (
        <ul className="mt-1 space-y-1">
          {qc.issues.map((i, k) => (
            <li key={k}>
              {i.severity === 'severe' ? '●' : '○'} {QC_LABEL[i.kind] ?? i.kind}
              {i.atS != null && <span className="opacity-60"> · ~{i.atS.toFixed(1)}s</span>}: {i.note}
            </li>
          ))}
        </ul>
      )}
      {qc.error && <p className="mt-0.5 opacity-70">The check did not finish: {qc.error.slice(0, 160)}</p>}
      {props.model && (props.onRegenerate || (qc.suggestion && props.onApplySuggestion)) && (
        <ModelChoice kind="video" {...props.model} disabled={props.busy} />
      )}
      {qc.suggestion && props.onApplySuggestion && (
        <SuggestionBox suggestion={qc.suggestion} busy={props.busy} onApply={props.onApplySuggestion} applyLabel={`Use it and Regenerate clip${withPick(props.model)}`} />
      )}
      {props.onRegenerate && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button disabled={props.busy} onClick={props.onRegenerate} className={button}>
            ↻ Regenerate clip{withPick(props.model)}
          </button>
          <span className="text-caption opacity-80">Nothing is regenerated until you press it.</span>
        </div>
      )}
      {report}
    </div>
  );
}

/**
 * A problem the user sees that the check passed: saved for every later check
 * of this shot (and the template's next clones), then the check runs again on
 * what the shot has now. Free: nothing is redrawn or regenerated.
 *
 * On a frame the user can also box WHERE it is (drag on the start or end frame):
 * the box goes with the note, the check looks at that area at full size, and the
 * next Redraw is told to fix what is there (lib/social/qcMisses.ts).
 */
function ReportMiss(props: {
  segmentId: string;
  stage: 'frame' | 'clip';
  busy?: boolean;
  onDone?: () => void;
  /** The frames to box the problem on (frame stage). */
  frames?: { start: string | null; end: string | null };
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const usable = (u: string | null | undefined) => Boolean(u && !u.startsWith('mock://'));
  const boxable = props.stage === 'frame' && usable(props.frames?.start);
  const [which, setWhich] = useState<'start' | 'end'>('start');
  const [box, setBox] = useState<Box | null>(null);
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/segments/${props.segmentId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'report_miss', stage: props.stage, note, ...(box ? { region: { frame: which, box } } : {}) }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setDone(true);
      setCheckError(typeof body?.checkError === 'string' ? body.checkError : null);
      setOpen(false);
      setNote('');
      setBox(null);
      props.onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };
  if (!open) {
    return (
      <p className="mt-1.5 text-caption">
        {done && !checkError && <span className="mr-2 text-success">✓ Saved — checked again with it.</span>}
        {done && checkError && <span className="mr-2 text-warn">✓ Saved — but the check did not run again ({checkError}); the earlier check is kept.</span>}
        <button type="button" className="underline opacity-80 hover:opacity-100" disabled={props.busy} onClick={() => setOpen(true)}>
          {boxable ? 'Report a problem the check missed (box it on the frame)' : 'Report a problem the check missed'}
        </button>
      </p>
    );
  }
  const image = which === 'end' ? props.frames?.end : props.frames?.start;
  return (
    <div className="mt-2 rounded-control border border-line bg-white/70 px-3 py-2 text-secondary text-ink">
      <p className="font-medium">What is wrong in this {props.stage === 'frame' ? 'frame' : 'clip'}?</p>
      <p className="mt-0.5 text-caption opacity-80">
        {boxable
          ? 'Drag a box over the wrong area, then say what is wrong there (“the background fur is lighter and flatter than shots 2 and 3”). '
          : 'Where and when, in a few words (“the 34 on the back turns plain at ~1.2s”). '}
        Every later check of this shot looks for it first — on a template run, the next clones too
        {props.stage === 'frame' ? ', and the next Redraw is told to fix it' : ''}. Then this {props.stage} is checked again. Free.
      </p>
      {boxable && (
        <div className="mt-2 space-y-1.5">
          {usable(props.frames?.end) && (
            <div className="flex gap-1.5">
              {(['start', 'end'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={buttonClass(which === f ? 'primary' : 'secondary', 'sm')}
                  onClick={() => {
                    setWhich(f);
                    setBox(null);
                  }}
                  disabled={sending}
                >
                  {f === 'start' ? 'Start frame' : 'End frame'}
                </button>
              ))}
            </div>
          )}
          {image && <RegionPicker src={image} box={box} onBox={setBox} disabled={sending} />}
          <p className="text-caption opacity-70">{box ? 'Area marked — drag again to redo it.' : 'No area marked (optional).'}</p>
        </div>
      )}
      <Textarea className="mt-2" rows={2} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} disabled={sending} />
      {error && <p className="mt-1 text-danger">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={sending || note.trim().length < 3} onClick={() => void send()}>
          {sending ? 'Checking again…' : 'Save and check again'}
        </button>
        {box && (
          <button type="button" className={button} disabled={sending} onClick={() => setBox(null)}>
            Clear the box
          </button>
        )}
        <button type="button" className={button} disabled={sending} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A frame to drag a box on; the box is kept as fractions of the picture (top-left origin). */
function RegionPicker(props: { src: string; box: Box | null; onBox: (b: Box | null) => void; disabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [live, setLive] = useState<Box | null>(null);
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const span = (a: { x: number; y: number }, b: { x: number; y: number }): Box => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });
  const shown = live ?? props.box;
  return (
    <div
      ref={ref}
      className={`relative inline-block touch-none select-none overflow-hidden rounded-md bg-black ${props.disabled ? 'opacity-60' : 'cursor-crosshair'}`}
      onPointerDown={(e) => {
        if (props.disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setDrag(p);
        setLive({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}
      onPointerMove={(e) => drag && setLive(span(drag, at(e)))}
      onPointerUp={(e) => {
        if (!drag) return;
        const b = span(drag, at(e));
        setDrag(null);
        setLive(null);
        // A click with no drag is not a box.
        props.onBox(b.x1 - b.x0 > 0.02 && b.y1 - b.y0 > 0.02 ? b : null);
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={props.src} alt="frame to mark" draggable={false} className="block max-h-[320px] w-auto" />
      {shown && (
        <span
          className="pointer-events-none absolute border-2 border-red-500 bg-red-500/15 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
          style={{ left: `${shown.x0 * 100}%`, top: `${shown.y0 * 100}%`, width: `${(shown.x1 - shown.x0) * 100}%`, height: `${(shown.y1 - shown.y0) * 100}%` }}
        />
      )}
    </div>
  );
}

/**
 * A prompt rewrite a check proposed: the new Picture / Motion text and why,
 * with the user's two ways to take it — into the fields to edit first, or
 * straight into a redraw / new clip. Nothing runs until one is pressed.
 */
export function SuggestionBox(props: {
  suggestion: PromptSuggestion;
  busy?: boolean;
  /** Put the text into the Picture / Motion fields, to edit before using it. */
  onEdit?: () => void;
  /** Save it and make the new frame or clip. */
  onApply?: () => void;
  applyLabel: string;
}) {
  const s = props.suggestion;
  if (s.appliedAt) {
    return (
      <p className="mt-1.5 opacity-80">
        ✓ Suggested prompt saved ({new Date(s.appliedAt).toLocaleTimeString()}){s.picture || s.endPicture ? '' : ' — it takes effect when the video is made'}.
      </p>
    );
  }
  return (
    <div className="mt-2 rounded-control border border-current/20 bg-white/70 px-3 py-2">
      <p className="font-semibold">✎ Suggested prompt fix</p>
      <p className="mt-0.5 opacity-80">{s.why}</p>
      {s.picture && (
        <details className="mt-1">
          <summary className="cursor-pointer opacity-80">New Picture</summary>
          <p className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-subtle p-2 text-ink">{s.picture}</p>
        </details>
      )}
      {s.endPicture && (
        <details className="mt-1">
          <summary className="cursor-pointer opacity-80">New End frame</summary>
          <p className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-subtle p-2 text-ink">{s.endPicture}</p>
        </details>
      )}
      {s.motion && (
        <details className="mt-1">
          <summary className="cursor-pointer opacity-80">New Motion</summary>
          <p className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-subtle p-2 text-ink">{s.motion}</p>
        </details>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {props.onApply && (
          <button disabled={props.busy} onClick={props.onApply} className={button}>
            {props.applyLabel}
          </button>
        )}
        {props.onEdit && (
          <button disabled={props.busy} onClick={props.onEdit} className={button}>
            Put into the fields to edit
          </button>
        )}
      </div>
    </div>
  );
}

/** A ModelChoice's list, value and setter, handed down from the shot that owns the pick. */
export type ModelPick = { options: ModelOption[] | undefined; value: string; onChange: (id: string) => void; runLabel?: string | null };

/** " with <model>" for a button that sends another model's pick; "" for the run's own. */
export function withPick(pick?: ModelPick): string {
  if (!pick?.value) return '';
  return ` with ${pick.options?.find((m) => m.id === pick.value)?.label ?? pick.value}`;
}

/**
 * Which model makes the next try of this shot (a failed check): the run's own,
 * or another the user switches to when the same model keeps failing. For that
 * one take only — the run keeps its models. The ids come from
 * /api/image-models and /api/video-models (components/ModelPicker.tsx).
 */
export function ModelChoice(props: {
  kind: 'image' | 'video';
  options: ModelOption[] | undefined;
  /** "" = the run's own model. */
  value: string;
  onChange: (id: string) => void;
  /** The run's model, by name, for the first option. */
  runLabel?: string | null;
  disabled?: boolean;
}) {
  // The environment default is the run's model when the run picked none; listed once, as "the run's".
  const options = (props.options ?? []).filter((m) => m.id !== 'default' && offeredModel(m));
  if (options.length < 2) return null;
  return (
    <label className="mt-2 flex flex-wrap items-center gap-1.5 text-caption">
      <span className="opacity-80">{props.kind === 'image' ? 'Draw the next try with' : 'Make the next try with'}</span>
      <select
        className="max-w-[260px] rounded-md border border-line bg-white px-1.5 py-0.5 text-caption text-ink"
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
        title="When the same model keeps failing on this shot, try another. This try only — the run keeps its own model."
      >
        <option value="">This run’s model{props.runLabel ? ` · ${props.runLabel}` : ''}</option>
        {options.map((m) => (
          <option key={m.id} value={m.id} disabled={!m.available}>
            {m.label}
            {m.available ? '' : ' (not ready)'}
          </option>
        ))}
      </select>
    </label>
  );
}
