'use client';

import { useState } from 'react';
import { FRAME_QC_LABEL, QC_LABEL, type ClipQc, type FrameQc, type PromptSuggestion } from '@/lib/social/clipQcTypes';
import { buttonClass, Textarea } from '@/components/ui';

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
  className?: string;
}) {
  const { qc } = props;
  if (!qc) return null;
  const report = props.segmentId ? <ReportMiss segmentId={props.segmentId} stage="frame" busy={props.busy} onDone={props.onReported} /> : null;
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
      {qc.suggestion && props.onApplySuggestion && (
        <SuggestionBox suggestion={qc.suggestion} busy={props.busy} onApply={props.onApplySuggestion} applyLabel="Use it and Regenerate clip" />
      )}
      {props.onRegenerate && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button disabled={props.busy} onClick={props.onRegenerate} className={button}>
            ↻ Regenerate clip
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
 */
function ReportMiss(props: { segmentId: string; stage: 'frame' | 'clip'; busy?: boolean; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/segments/${props.segmentId}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'report_miss', stage: props.stage, note }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setDone(true);
      setOpen(false);
      setNote('');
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
        {done && <span className="mr-2 text-success">✓ Saved — checked again with it.</span>}
        <button type="button" className="underline opacity-80 hover:opacity-100" disabled={props.busy} onClick={() => setOpen(true)}>
          Report a problem the check missed
        </button>
      </p>
    );
  }
  return (
    <div className="mt-2 rounded-control border border-line bg-white/70 px-3 py-2 text-secondary text-ink">
      <p className="font-medium">What is wrong in this {props.stage === 'frame' ? 'frame' : 'clip'}?</p>
      <p className="mt-0.5 text-caption opacity-80">
        Where and when, in a few words (“the 34 on the back turns plain at ~1.2s”). Every later check of this shot looks for it first — on a template run, the next clones too. Then this {props.stage} is checked again. Free.
      </p>
      <Textarea className="mt-2" rows={2} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} disabled={sending} />
      {error && <p className="mt-1 text-danger">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={sending || note.trim().length < 3} onClick={() => void send()}>
          {sending ? 'Checking again…' : 'Save and check again'}
        </button>
        <button type="button" className={button} disabled={sending} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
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
