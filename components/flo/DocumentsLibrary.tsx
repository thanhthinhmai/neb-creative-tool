'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Empty, Input, PageHeader, PageShell, Segmented, Spinner } from '@/components/ui';
import { DocViewer, KIND_LABEL, type FloDocument } from './DocViewer';

interface Row extends Omit<FloDocument, 'body'> {
  snippet: string;
}

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'document', label: 'Documents' },
  { id: 'research', label: 'Research' },
  { id: 'brand_brief', label: 'Brand brief' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Clips' },
] as const;

/**
 * Everything the AI Copywriter saved for the brand — scripts, hooks, research,
 * the brand brief, images and clips — to find, read, edit and send on.
 */
export function DocumentsLibrary() {
  const [kind, setKind] = useState<(typeof FILTERS)[number]['id']>('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (kind !== 'all') params.set('kind', kind);
    if (q.trim()) params.set('q', q.trim());
    const res = await fetch(`/api/flo/documents?${params}`, { cache: 'no-store' }).catch(() => null);
    const j = res?.ok ? await res.json() : { documents: [] };
    setRows(j.documents);
  }, [kind, q]);

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="AI Copywriter"
        title="Documents"
        description="What the AI Copywriter saved: scripts, hooks, research, the brand brief, images and clips. Open one to read, edit, copy or send it to Video Ads or Static Ads."
        actions={<Button href="/copywriter">Back to the chat</Button>}
      />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Segmented options={FILTERS} value={kind} onChange={setKind} />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search titles and text…"
          aria-label="Search documents"
          className="w-full sm:w-[320px]"
        />
      </div>
      {!rows ? (
        <div className="flex justify-center py-16">
          <Spinner size={22} />
        </div>
      ) : !rows.length ? (
        <Empty title={q || kind !== 'all' ? 'Nothing matches.' : 'Nothing saved yet.'} action={<Button href="/copywriter">Write something</Button>}>
          {q || kind !== 'all' ? 'Try another word or filter.' : 'Ask the AI Copywriter for a script or hooks with “Create: Document” and it lands here.'}
        </Empty>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((d) => (
            <li key={d.id} className="min-w-0">
              <button
                onClick={() => setOpen(d.id)}
                title={d.title}
                className="flex h-full w-full min-w-0 flex-col rounded-card border border-line bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
              >
                {d.kind === 'image' && d.mediaUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={d.mediaUrl} alt="" className="mb-3 aspect-video w-full rounded-control object-cover" />
                )}
                <span className="mb-1.5 flex items-center gap-2">
                  <Badge tone={d.kind === 'brand_brief' ? 'accent' : 'neutral'}>{KIND_LABEL[d.kind]}</Badge>
                  <span className="text-caption tabular-nums text-ink-3">{new Date(d.updatedAt).toLocaleDateString()}</span>
                </span>
                <span className="line-clamp-2 break-words text-subsection text-ink">{d.title}</span>
                {d.snippet && <span className="mt-1.5 line-clamp-3 break-words text-secondary text-ink-3">{d.snippet}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <DocViewer key={open ?? 'none'} id={open} onClose={() => setOpen(null)} onChanged={() => void load()} />
    </PageShell>
  );
}
