import type { ReactNode } from 'react';
import type { ShotCost } from '@/lib/queue/shotCosts';
import { veoRisks } from '@/lib/social/veoRisks';
import { costLabel } from '@/lib/domain/pricing';
import type { QcRounds } from '@/lib/social/clipQcTypes';

/**
 * A shot's spend and its warnings, shared by the run page and the editor:
 *
 *   ShotCostChip      clips and frames made, credits charged — so seven tries
 *                     at one shot show before the eighth.
 *   RepeatedFailure   the same problem three times (lib/queue/shotCosts.ts):
 *                     stop regenerating and change the approach.
 *   VeoRiskNote       a shot the video model is known to break, said before
 *                     its clip is paid for (lib/social/veoRisks.ts).
 */

export function ShotCostChip({ cost, billing }: { cost?: ShotCost | null; billing?: boolean }) {
  if (!cost || (cost.clips === 0 && cost.frames === 0)) return null;
  const many = cost.clips >= 3;
  return (
    <span
      title={`${cost.clips} clip${cost.clips === 1 ? '' : 's'} made (${cost.failed} failed or refused), ${cost.frames} frame redraw${cost.frames === 1 ? '' : 's'}; ${costLabel(cost.credits, Boolean(billing))} charged, the first generation estimated.`}
      className={`inline-flex h-6 items-center whitespace-nowrap rounded-full border px-2 text-[12px] font-medium tabular-nums ${many ? 'border-warn-line bg-warn-soft text-warn' : 'border-line-strong bg-subtle text-ink-2'}`}
    >
      {cost.clips} clip{cost.clips === 1 ? '' : 's'}
      {cost.failed > 0 && ` (${cost.failed} failed)`}
      {cost.frames > 0 && ` · ${cost.frames} redraw${cost.frames === 1 ? '' : 's'}`} · {costLabel(cost.credits, Boolean(billing))}
    </span>
  );
}

export function RepeatedFailure({ cost, className }: { cost?: ShotCost | null; className?: string }) {
  const r = cost?.repeated;
  if (!r) return null;
  return (
    <div className={`rounded-control border border-warn-line bg-warn-soft px-3 py-2 text-secondary text-warn ${className ?? ''}`}>
      <p className="font-semibold">
        ⚠ Same problem {r.count}× — {r.label}. Regenerating again is unlikely to fix it.
      </p>
      <p className="mt-0.5">{r.advice}</p>
    </div>
  );
}

export function VeoRiskNote(props: {
  seg: Parameters<typeof veoRisks>[0];
  className?: string;
}) {
  const risks = veoRisks(props.seg);
  if (!risks.length) return null;
  return (
    <div className={`space-y-1 ${props.className ?? ''}`}>
      {risks.map((r) => (
        <details key={r.id} className="rounded-control border border-accent-line bg-accent-soft px-3 py-2 text-secondary text-violet-900">
          <summary className="cursor-pointer select-none font-semibold">⚑ Known video-model risk: {r.title}</summary>
          <p className="mt-1">{r.problem}</p>
          <p className="mt-1">
            <span className="font-medium">What worked: </span>
            {r.recipe}
          </p>
        </details>
      ))}
    </div>
  );
}

const APPROACH: Record<string, string> = {
  same: 'made again',
  suggestion: 'with the QC’s rewritten prompt',
  drop_end_frame: 'without the end frame',
  send_end_frame: 'with the end frame',
  rewrite: 'new picture words',
  rewrite_frame: 'new picture words',
  rewrite_motion: 'new motion words',
  redraw_frame: 'new start frame + clip',
  zoom_out: 'zoomed out',
};

/** The fixes the QC auto-fix made on a shot (lib/queue/autoFix.ts), newest last. */
export function AutoFixNote({ cost, className }: { cost?: ShotCost | null; className?: string }) {
  const tries = cost?.autoFix ?? [];
  if (!tries.length) return null;
  return (
    <details className={`rounded-control border border-line bg-subtle px-3 py-2 text-secondary text-ink-2 ${className ?? ''}`}>
      <summary className="cursor-pointer select-none font-medium">
        ⟳ Auto-fix: {tries.length} fix{tries.length === 1 ? '' : 'es'} — last: try {tries[tries.length - 1].attempt}, {APPROACH[tries[tries.length - 1].approach] ?? tries[tries.length - 1].approach} ({tries[tries.length - 1].status})
      </summary>
      <ol className="mt-1 space-y-1">
        {tries.map((t, i) => (
          <li key={i}>
            <span className="font-medium">Try {t.attempt}</span> · {t.stage} · {APPROACH[t.approach] ?? t.approach} · {t.status}
            {t.credits ? ` · ${t.credits} credits` : ''} — {t.reason}
            {t.error ? <span className="text-danger"> ({t.error.slice(0, 160)})</span> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** The whole-run QC rounds and the auto-fix state (runs.qc_rounds). */
export function QcRoundsPanel({ rounds, className, action }: { rounds?: QcRounds | null; className?: string; action?: ReactNode }) {
  if (!rounds || (!rounds.frames && !rounds.clips && !rounds.speed && !rounds.autoFix && !rounds.motionRisk)) return null;
  const mark = (v?: string) => (v === 'fail' ? '✕' : v === 'warn' ? '⚠' : '✓');
  const tone = (v?: string) => (v === 'fail' ? 'text-danger' : v === 'warn' ? 'text-warn' : 'text-success');
  const fix = rounds.autoFix;
  return (
    <div className={`space-y-1.5 text-secondary ${className ?? ''}`}>
      {fix && (
        <p className={fix.state === 'stopped' ? 'text-danger' : fix.state === 'done' ? 'text-success' : 'text-ink-2'}>
          <span className="font-semibold">Auto-fix: {fix.state === 'working' ? 'fixing red shots…' : fix.state === 'done' ? 'every frame and clip passes QC' : fix.byUser ? 'stopped by you' : 'stopped'}</span>
          {` · ${fix.spent} credits`}
          {fix.note && !fix.byUser ? ` — ${fix.note}` : fix.byUser ? ' — nothing more is fixed, approved or exported on its own' : ''}
        </p>
      )}
      {action}
      {rounds.frames && (
        <p>
          <span className={`font-semibold ${tone(rounds.frames.verdict)}`}>{mark(rounds.frames.verdict)} All frames</span>
          {rounds.frames.issues.length ? ` — ${rounds.frames.issues.map((i) => `shot ${i.shot}: ${i.note}`).join(' · ')}` : ' — consistent'}
        </p>
      )}
      {rounds.clips && (
        <p>
          <span className={`font-semibold ${tone(rounds.clips.verdict)}`}>{mark(rounds.clips.verdict)} All clips</span>
          {rounds.clips.issues.length ? ` — ${rounds.clips.issues.map((i) => `shot ${i.shot}: ${i.note}`).join(' · ')}` : ' — hold together'}
        </p>
      )}
      {rounds.motionRisk && rounds.motionRisk.shots.some((r) => r.level !== 'low') && (
        <p>
          <span className="font-semibold text-ink-2">Motion risk</span>
          {' — '}
          {rounds.motionRisk.shots
            .filter((r) => r.level !== 'low')
            .map(
              (r) =>
                `${r.shot}: ${r.level}${r.short ? ', short' : ''}${r.handheld ? ', handheld' : ''}${r.cause === 'product' || r.cause === 'mixed' ? ', moved by the product' : ''}${r.originalMotion ? ' → motion rewritten' : r.rewrittenMotion ? ' → rewrite proposed' : ''}${r.cameraFromReference ? ' → reference camera' : ''}`,
            )
            .join('  |  ')}
        </p>
      )}
      {rounds.speed && (
        <p>
          <span className={`font-semibold ${tone(rounds.speed.verdict)}`}>{mark(rounds.speed.verdict)} Speed · motion</span>
          {' — '}
          {rounds.speed.shots
            .map((r) => `${r.shot}: ${r.speed}×${r.motion != null ? ` · ${r.stillReference ? 'still ref' : `${r.motion}`}` : ''}${r.verdict === 'fail' ? ' ✕' : ''}`)
            .join('  |  ')}
        </p>
      )}
    </div>
  );
}
