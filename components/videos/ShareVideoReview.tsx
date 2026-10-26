'use client';

import { useState } from 'react';
import { Badge, Button, Empty, Field, Input, Notice, Textarea } from '@/components/ui';

/**
 * The review page a shared video link opens: each video, and an Approve /
 * Request changes answer per video. Covers the whole window — the reviewer
 * sees the videos, not the app around them. An answer given before the
 * latest export is marked as about an earlier cut.
 */

interface SharedVideo {
  token: string;
  name: string;
  url: string | null;
  exportedAt: string | null;
  review: { status: 'approved' | 'changes'; comment: string; by: string; at: string } | null;
}

export function ShareVideoReview({ videos }: { videos: SharedVideo[] }) {
  const [by, setBy] = useState('');
  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-canvas text-ink">
      <div className="mx-auto w-full max-w-[1120px] px-4 py-8 sm:px-6 lg:py-12">
        {!videos.length ? (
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
                  {videos.length === 1 ? videos[0].name : `${videos.length} video ads`}
                </h1>
                <p className="mt-2 max-w-[600px] text-body text-ink-3">
                  Watch each video, then approve it or say what should change. Your answer goes straight to the team.
                </p>
              </div>
              <div className="w-full sm:w-[300px]">
                <Field label="Your name">
                  <Input value={by} onChange={(e) => setBy(e.target.value)} placeholder="So the team knows who answered" />
                </Field>
              </div>
            </header>
            <div className="space-y-6">
              {videos.map((v, i) => (
                <VideoCard key={v.token} video={v} by={by} index={videos.length > 1 ? i + 1 : null} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function VideoCard({ video, by, index }: { video: SharedVideo; by: string; index: number | null }) {
  const [comment, setComment] = useState('');
  const [review, setReview] = useState(video.review);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const earlierCut = Boolean(review && video.exportedAt && new Date(review.at) < new Date(video.exportedAt));

  async function answer(status: 'approved' | 'changes') {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/share/video/${video.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status, comment, by }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not send.');
    else {
      setReview(j.review);
      setComment('');
    }
  }

  return (
    <section className="grid min-w-0 overflow-hidden rounded-card border border-line bg-surface shadow-card lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="grid min-h-[320px] min-w-0 place-items-center bg-[#111113] p-3 sm:p-5">
        {video.url ? (
          <video src={video.url} controls playsInline preload="metadata" className="max-h-[72vh] w-auto max-w-full rounded-control" />
        ) : (
          <p className="text-body text-white/70">Not exported yet.</p>
        )}
      </div>
      <div className="min-w-0 border-t border-line p-5 sm:p-6 lg:border-l lg:border-t-0">
        {/* Sticky: the answer buttons stay in view beside a tall ad. */}
        <div className="flex flex-col gap-4 lg:sticky lg:top-6">
          <div className="min-w-0">
            {index && <p className="text-caption text-ink-3">Video {index}</p>}
            <p className="break-words text-subsection text-ink">{video.name}</p>
          </div>
          {review && (
            <Notice tone={review.status === 'approved' ? 'success' : 'warn'} title={review.status === 'approved' ? 'Approved' : 'Changes asked'}>
              <span className="break-words">
                by {review.by} · {new Date(review.at).toLocaleString()}
              </span>
              {earlierCut && <Badge className="ml-2">earlier cut</Badge>}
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
        </div>
      </div>
    </section>
  );
}
