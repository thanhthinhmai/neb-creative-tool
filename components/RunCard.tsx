import Link from 'next/link';
import type { runs } from '@/lib/db/schema';
import type { RunStage, StageProgress } from '@/lib/domain/types';
import { imageModelLabel } from '@/lib/domain/modelLabel';
import { Badge, buttonClass } from '@/components/ui';

type Run = typeof runs.$inferSelect;
type Tone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger';

const STATUS_TONE: Record<string, Tone> = {
  ready: 'success',
  running: 'accent',
  queued: 'neutral',
  awaiting_prompt_review: 'warn',
  awaiting_frame_review: 'warn',
  approved: 'accent',
  failed: 'danger',
  cancelled: 'neutral',
};

function fanOut(p: StageProgress | undefined): string {
  if (!p) return '—';
  if (p.state === 'waiting') return 'Waiting';
  if (p.submitted === undefined) return p.state === 'ready' ? 'Done' : 'Working';
  return `${p.ready ?? 0}/${p.submitted}`;
}

export function RunCard({ run }: { run: Run }) {
  const imageModel = imageModelLabel(run);
  const stages = (run.stages ?? {}) as Partial<Record<RunStage, StageProgress>>;
  const videos = stages.videos;

  const cells: [string, string][] = [
    ['Audio', fanOut(stages.voiceover)],
    ['Planning', fanOut(stages.planning)],
    ['Frames', fanOut(stages.images)],
    ['Videos', fanOut(stages.videos)],
    ['Editor', fanOut(stages.building_editor)],
  ];

  // The whole card opens the run; a finished run also gets a direct way into
  // the editor. A link cannot sit inside a link, so the card's link is a
  // full-size overlay and the editor link sits above it.
  return (
    <div className="relative rounded-card border border-line bg-surface p-4 transition-colors hover:border-line-strong">
      <Link href={`/runs/${run.id}`} aria-label={`Open run ${run.name}`} className="absolute inset-0 rounded-card" />
      <div className="mb-2 flex items-start justify-between gap-2">
        <span className="min-w-0 break-words text-subsection text-ink">{run.name}</span>
        <span className="relative z-10 flex shrink-0 items-center gap-2">
          {run.status === 'ready' && (
            <Link href={`/editor/${run.id}`} className={buttonClass('primary', 'sm')}>
              Editor →
            </Link>
          )}
          <Badge tone={STATUS_TONE[run.status] ?? 'neutral'}>{run.status.replace(/_/g, ' ')}</Badge>
        </span>
      </div>

      <div className="mb-3 flex flex-wrap gap-1.5">
        <Badge>{run.mode === 'full_auto' ? 'Full auto' : 'Review frames first'}</Badge>
        <Badge>{run.aspectRatio}</Badge>
        {imageModel && <Badge>{imageModel} images</Badge>}
        <Badge>{run.characterStyleId}</Badge>
        {run.estimate && <Badge>{run.estimate.total} credits</Badge>}
      </div>

      <div className="grid grid-cols-3 gap-px overflow-hidden rounded-control border border-line bg-line sm:grid-cols-5">
        {cells.map(([label, value]) => (
          <div key={label} className="min-w-0 bg-canvas px-3 py-2">
            <div className="truncate text-caption text-ink-3">{label}</div>
            <div className="text-secondary tabular-nums text-ink">{value}</div>
          </div>
        ))}
      </div>

      {videos?.failed ? (
        <p className="mt-2 text-caption text-warn">
          {videos.failed} clip{videos.failed === 1 ? '' : 's'} need review — fix them individually in the editor rather than re-running.
        </p>
      ) : null}

      {run.error && <p className="mt-2 break-words text-caption text-danger">{run.error}</p>}
    </div>
  );
}
