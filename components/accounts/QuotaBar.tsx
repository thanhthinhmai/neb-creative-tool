'use client';

import { useState } from 'react';

/**
 * One usage window of a plan — how full it is and when it resets — for the
 * Accounts cards (Claude · plan, ChatGPT · direct). Amber from 75%, red at 90%.
 */
export function QuotaBar(props: { label: string; percent: number | null; resetsAt: number | null }) {
  // The time the card was drawn: the render itself stays pure.
  const [now] = useState(() => Date.now());
  const pct = props.percent == null ? null : Math.max(0, Math.min(100, props.percent));
  const past = props.resetsAt != null && props.resetsAt < now;
  const tone = pct == null || past ? 'bg-ink-4' : pct >= 90 ? 'bg-danger' : pct >= 75 ? 'bg-warn' : 'bg-success';
  // Past its reset time: a new window, nothing known to be used in it yet (the 0% is that, not a reading).
  const reset = props.resetsAt ? (past ? `new window since ${resetLabel(props.resetsAt, now)}` : `resets ${resetLabel(props.resetsAt, now)}`) : '';
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-ink-2">
      <span className="flex min-w-0 flex-1 basis-[220px] items-center gap-2.5 sm:max-w-[340px]">
        <span className="w-[64px] shrink-0 text-ink-3">{props.label}</span>
        <span className="relative h-1.5 min-w-[72px] flex-1 overflow-hidden rounded-full bg-subtle ring-1 ring-inset ring-line">
          <span className={`absolute inset-y-0 left-0 rounded-full ${tone}`} style={{ width: `${past ? 0 : (pct ?? 0)}%` }} />
        </span>
        <span className="w-[38px] shrink-0 text-right font-medium tabular-nums text-ink">{pct == null ? '?' : past ? '0%' : `${Math.round(pct)}%`}</span>
      </span>
      {reset && <span className="min-w-0 text-ink-3">{reset}</span>}
    </div>
  );
}

/** "in 3 h 20 min (Tue 17:50)", or a date when it is days away. */
export function resetLabel(at: number, now: number): string {
  const ms = at - now;
  const clock = new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  if (ms <= 0) return clock;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  if (h >= 48) return `${new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  return `in ${h ? `${h} h ` : ''}${m} min (${clock})`;
}

/** "read 5 min ago" for a figure kept from an earlier check. */
export function readAgo(at: number): string {
  const min = Math.round((Date.now() - at) / 60_000);
  return min < 1 ? 'read just now' : min < 90 ? `read ${min} min ago` : `read ${new Date(at).toLocaleString()}`;
}
