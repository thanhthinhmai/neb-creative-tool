'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Modal, toast } from '@/components/ui';
import { sourceLabel } from '@/lib/sales/sources';
import type { VideoSales } from '@/lib/sales/store';

/** On a finished video: the product link to post with it, and the orders that link brought. Nothing when the order system does not tell where buyers came from. */
export function ProductLinks({ runId }: { runId: string }) {
  const [v, setV] = useState<VideoSales | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetch(`/api/sales/videos/${encodeURIComponent(runId)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: VideoSales | null) => alive && setV(j))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [runId]);
  if (!v) return null;
  const orders = v.orders.reduce((n, o) => n + o.orders, 0);
  return (
    <>
      {orders > 0 && (
        <Badge tone="success" title={`${v.orders.map((o) => `${sourceLabel(o.source)} ${o.orders}`).join(', ')}. By this video's product links, last 30 days.`}>
          {orders} order{orders === 1 ? '' : 's'}
        </Badge>
      )}
      {v.links.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          Product link…
        </Button>
      )}
      {open && (
        <Modal open onClose={() => setOpen(false)} width={520} title="Product link for this video">
          <p className="mb-3 text-[13.5px] text-ink-3">Post the video with the link of that site: the orders it brings then show here.</p>
          <ul className="space-y-2">
            {v.links.map((l) => (
              <li key={l.on} className="flex items-center gap-3">
                <span className="w-20 shrink-0 text-[14px] text-ink">{sourceLabel(l.on)}</span>
                <span className="min-w-0 flex-1 truncate text-caption text-ink-3" title={l.url}>
                  {l.url}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Copy the ${sourceLabel(l.on)} link`}
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(l.url)
                      .then(() => toast.success(`${sourceLabel(l.on)} link copied.`))
                      .catch(() => toast.error('Could not copy.'))
                  }
                >
                  Copy
                </Button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  );
}
