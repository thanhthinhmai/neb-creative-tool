'use client';

import { useState } from 'react';
import { Badge, Button, Empty, Field, Input, Notice, Segmented, Textarea } from '@/components/ui';

/**
 * The review page a shared link opens: each ad at every size, and an
 * Approve / Request changes answer per ad. It covers the whole window — the
 * reviewer sees the ads, not the app around them.
 */

interface SharedAd {
  token: string;
  name: string;
  exports: Record<string, string>;
  review: { status: 'approved' | 'changes'; comment: string; by: string; at: string } | null;
}

const ORDER = ['4:5', '1:1', '9:16', '1.91:1'];

export function ShareReview({ ads }: { ads: SharedAd[] }) {
  const [by, setBy] = useState('');
  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-canvas text-ink">
      <div className="mx-auto w-full max-w-[1120px] px-4 py-8 sm:px-6 lg:py-12">
        {!ads.length ? (
          <div className="grid min-h-[60vh] place-items-center">
            <Empty className="w-full max-w-[460px] border-solid bg-surface" title="This review link has expired">
              It is no longer shared. Ask the sender for a new link.
            </Empty>
          </div>
        ) : (
          <>
            <header className="mb-8 flex flex-wrap items-end justify-between gap-5">
              <div className="min-w-0">
                <p className="mb-1.5 text-caption font-semibold uppercase tracking-[0.08em] text-accent">For your review</p>
                <h1 className="break-words text-[26px] font-semibold leading-tight tracking-tight sm:text-title">
                  {ads.length === 1 ? ads[0].name : `${ads.length} image ads`}
                </h1>
                <p className="mt-2 max-w-[600px] text-body text-ink-3">Approve each ad, or say what should change. Your answer goes straight to the team.</p>
              </div>
              <div className="w-full sm:w-[300px]">
                <Field label="Your name">
                  <Input value={by} onChange={(e) => setBy(e.target.value)} placeholder="So the team knows who answered" />
                </Field>
              </div>
            </header>
            <div className="space-y-6">
              {ads.map((ad, i) => (
                <ShareCard key={ad.token} ad={ad} by={by} index={ads.length > 1 ? i + 1 : null} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ShareCard({ ad, by, index }: { ad: SharedAd; by: string; index: number | null }) {
  const sizes = ORDER.filter((s) => ad.exports[s]).concat(Object.keys(ad.exports).filter((s) => !ORDER.includes(s) && ad.exports[s]));
  const [size, setSize] = useState(sizes[0] ?? '');
  const [comment, setComment] = useState('');
  const [review, setReview] = useState(ad.review);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function answer(status: 'approved' | 'changes') {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/share/static/${ad.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status, comment, by }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not send.');
    else setReview(j.review);
  }

  return (
    <section className="grid min-w-0 overflow-hidden rounded-card border border-line bg-surface shadow-card lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 bg-[#f1f0ec] p-4 sm:p-6">
        {sizes.length > 1 && <Segmented size="sm" className="mb-4" options={sizes.map((s) => ({ id: s, label: s }))} value={size} onChange={setSize} />}
        <div className="grid min-h-[280px] place-items-center">
          {size ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ad.exports[size]} alt={`${ad.name} — ${size}`} className="max-h-[72vh] w-auto max-w-full rounded-control shadow-pop" />
          ) : (
            <p className="text-body text-ink-3">Not exported yet.</p>
          )}
        </div>
      </div>
      <div className="min-w-0 border-t border-line p-5 sm:p-6 lg:border-l lg:border-t-0">
        {/* Sticky: the answer buttons stay in view beside a tall ad. */}
        <div className="flex flex-col gap-4 lg:sticky lg:top-6">
          <div className="min-w-0">
            {index && <p className="text-caption text-ink-3">Ad {index}</p>}
            <p className="break-words text-subsection text-ink">{ad.name}</p>
          </div>
          {review && (
            <Notice tone={review.status === 'approved' ? 'success' : 'warn'} title={review.status === 'approved' ? 'Approved' : 'Changes asked'}>
              <span className="break-words">
                by {review.by} · {new Date(review.at).toLocaleString()}
              </span>
              {review.comment && <span className="mt-1 block break-words">“{review.comment}”</span>}
            </Notice>
          )}
          <Field label="Comment" hint="Needed to ask for changes.">
            <Textarea rows={4} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="What should change?" />
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
            <Button variant="primary" size="lg" className="flex-1 !bg-success hover:!bg-emerald-800" disabled={busy} onClick={() => void answer('approved')}>
              Approve
            </Button>
            <Button size="lg" className="flex-1" disabled={busy} onClick={() => void answer('changes')}>
              Request changes
            </Button>
          </div>
          {review && <Badge className="self-start">You can answer again — the latest answer counts.</Badge>}
        </div>
      </div>
    </section>
  );
}
