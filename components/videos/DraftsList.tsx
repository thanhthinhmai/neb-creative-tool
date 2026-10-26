'use client';

import { useRouter } from 'next/navigation';
import { Badge, Button, Menu, confirmDialog, toast } from '@/components/ui';

export interface Draft {
  id: string;
  name: string;
  status: string;
  kind: string;
  productName: string;
  date: string;
  maker: string | null;
  canChange: boolean;
}

/**
 * Projects still being prepared (no video yet): one row each — status,
 * Continue, and Delete in a ⋯ menu. Rows are not clipped, so the menu opens
 * over what follows.
 */
export function DraftsList({ drafts }: { drafts: Draft[] }) {
  const router = useRouter();

  async function remove(d: Draft) {
    const ok = await confirmDialog({ title: `Delete “${d.name}”?`, message: 'The draft and its analysis are removed.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const res = await fetch(`/api/social/${d.id}`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not delete.');
    toast.success('Deleted.');
    router.refresh();
  }

  return (
    <section className="mb-6">
      <h2 className="mb-2 text-[15px] font-semibold text-ink">Being prepared</h2>
      <ul className="divide-y divide-line rounded-card border border-line bg-surface">
        {drafts.map((d) => {
          const status =
            d.status === 'ready'
              ? { text: 'Plan ready', tone: 'success' as const }
              : d.status === 'failed'
                ? { text: 'Failed', tone: 'danger' as const }
                : { text: 'Analysing…', tone: 'accent' as const };
          return (
            <li key={d.id} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 first:rounded-t-card last:rounded-b-card hover:bg-subtle">
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-body font-medium text-ink" title={d.name}>
                  {d.name}
                </p>
                <p className="truncate text-[13px] text-ink-3" title={`${d.kind.toUpperCase()} · ${d.productName}`}>
                  {d.kind.toUpperCase()} · {d.productName} · {d.date}
                  {d.maker ? ` · by ${d.maker}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone={status.tone} pulse={status.tone === 'accent'}>
                  {status.text}
                </Badge>
                <Button size="sm" variant={d.status === 'ready' ? 'primary' : 'secondary'} href={`/create?project=${d.id}`}>
                  {d.status === 'ready' ? 'Continue' : 'Open'}
                </Button>
                {d.canChange && <Menu label="More" align="end" items={[{ label: 'Delete', danger: true, onSelect: () => void remove(d) }]} />}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
