import type { ShotCost } from '@/lib/queue/shotCosts';
import { veoRisks } from '@/lib/social/veoRisks';
import { costLabel } from '@/lib/domain/pricing';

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
