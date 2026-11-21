'use client';

import { useState } from 'react';
import { Badge, Button, buttonClass, confirmDialog, cx, Notice, toast } from '@/components/ui';
import { LOCAL_ONLY_NOTE, shareLinkOf } from '@/lib/shareLink';

/** Pieces both static ad editors use: the editable name, the check of the rendered files, the ZIP. */

export function EditableName(props: { id: string; name: string; onSaved: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(props.name);
  async function save() {
    setEditing(false);
    const name = value.trim();
    if (!name || name === props.name) return setValue(props.name);
    const res = await fetch(`/api/static/${props.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null);
    if (res?.ok) props.onSaved(name);
    else setValue(props.name);
  }
  return editing ? (
    <input
      autoFocus
      value={value}
      aria-label="Ad name"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void save();
        if (e.key === 'Escape') {
          setValue(props.name);
          setEditing(false);
        }
      }}
      className="w-full min-w-0 rounded-control border border-line-strong bg-surface px-2.5 py-0.5 text-[24px] font-semibold tracking-tight text-ink outline-none focus:border-violet-400 focus:ring-4 focus:ring-focus"
    />
  ) : (
    <h1 className="flex min-w-0 items-center gap-2 text-[24px] font-semibold leading-tight tracking-tight text-ink">
      <button type="button" onClick={() => setEditing(true)} title={`${props.name} — click to rename`} className="min-w-0 truncate rounded-control text-left hover:bg-subtle">
        {props.name}
      </button>
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label="Rename"
        title="Rename"
        className="grid size-8 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-subtle hover:text-ink"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 20h9" />
          <path d="M16.4 3.6a2 2 0 0 1 3 3L7 19l-4 1 1-4z" />
        </svg>
      </button>
    </h1>
  );
}

export interface StaticQc {
  /** error = the check itself could not run (shown with "Check again"). */
  verdict: 'pass' | 'warn' | 'fail' | 'error';
  issues: { severity: 'severe' | 'minor'; size?: string; note: string }[];
  checkedAt: string;
  error?: string;
}

/** The QC verdict as a short badge (cards, headers). */
export function QcBadge({ qc }: { qc: StaticQc }) {
  const n = qc.issues.length;
  const tip = qc.verdict === 'error' ? `The check could not run: ${qc.error ?? ''}` : qc.issues.map((i) => `${i.size ?? ''} ${i.note}`).join('\n') || 'No issues';
  if (qc.verdict === 'pass')
    return (
      <Badge tone="success" title={tip}>
        QC passed
      </Badge>
    );
  if (qc.verdict === 'warn')
    return (
      <Badge tone="warn" title={tip}>
        {n ? `${n} QC note${n === 1 ? '' : 's'}` : 'QC notes'}
      </Badge>
    );
  if (qc.verdict === 'error')
    return (
      <Badge tone="neutral" title={tip}>
        QC didn’t run
      </Badge>
    );
  return (
    <Badge tone="danger" title={tip}>
      {n ? `${n} QC problem${n === 1 ? '' : 's'}` : 'QC problems'}
    </Badge>
  );
}

const TONE = { pass: 'success', warn: 'warn', fail: 'danger', error: 'info' } as const;

/** The last check of the rendered files: it reports only — fixes are the user's. */
export function QcPanel(props: {
  id: string;
  qc: StaticQc | null;
  exported: boolean;
  onChecked: (ad: unknown) => void;
  onFix?: () => void;
  fixing?: boolean;
  /** The product's facts are known (the check needs them for claims). */
  hasFacts?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function check() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/static/${props.id}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'check' }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'The check could not run.');
      // The ad now carries verdict "error": show it.
      const again = await fetch(`/api/static/${props.id}`, { cache: 'no-store' })
        .then((x) => (x.ok ? x.json() : null))
        .catch(() => null);
      if (again?.ad) props.onChecked(again.ad);
    } else props.onChecked(j.ad);
  }
  const qc = props.qc;
  const title = !qc
    ? !props.exported
      ? 'Export to check'
      : props.hasFacts === false
        ? 'Add the product facts to check'
        : 'Not checked yet'
    : qc.verdict === 'pass'
      ? 'Check passed'
      : qc.verdict === 'warn'
        ? `Check: ${qc.issues.length} minor issue${qc.issues.length === 1 ? '' : 's'}`
        : qc.verdict === 'error'
          ? 'The check didn’t run'
          : `Check: ${qc.issues.length} problem${qc.issues.length === 1 ? '' : 's'}`;
  return (
    <Notice
      tone={qc ? TONE[qc.verdict] : 'info'}
      title={title}
      action={
        props.exported ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void check()}>
            {busy ? 'Checking…' : qc ? 'Check again' : 'Check'}
          </Button>
        ) : null
      }
    >
      {error && <p className="mt-1 text-danger">{error}</p>}
      {qc?.verdict === 'error' && !error && <p className="mt-1">{qc.error ?? 'Claude could not be reached.'} Press Check again.</p>}
      {qc?.issues.length ? (
        <ul className="mt-1.5 space-y-1.5">
          {qc.issues.map((i, k) => (
            <li key={k} className="break-words">
              {i.size && i.size !== 'all' ? <b className="mr-1">{i.size}</b> : null}
              {i.note}
            </li>
          ))}
        </ul>
      ) : null}
      {qc?.issues.length && props.onFix ? (
        <Button size="sm" variant="accent" className="mt-2.5" onClick={props.onFix} disabled={props.fixing}>
          {props.fixing ? 'Working out a fix…' : 'Propose a fix'}
        </Button>
      ) : null}
      <p className="mt-2 text-caption font-normal opacity-75">Checks the rendered files: words that do not fit, claims not in the facts, anything left of the reference brand.</p>
    </Notice>
  );
}

export function ZipLink(props: { ids: string[]; label?: string; className?: string; format?: 'png' | 'jpg' }) {
  return (
    <a href={`/api/static/zip?ids=${props.ids.join(',')}${props.format === 'jpg' ? '&format=jpg' : ''}`} className={props.className ?? buttonClass('secondary', 'sm')}>
      {props.label ?? 'ZIP'}
    </a>
  );
}

/** Share ads for review: makes (or reuses) their link and offers to copy it — or to stop sharing (the link stops working). */
export function ShareButton(props: { ids: string[]; label?: string; className?: string; onRevoked?: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  const [local, setLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  async function share() {
    setBusy(true);
    const res = await fetch('/api/static/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: props.ids }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (j.path) {
      const made = shareLinkOf(j, window.location.origin);
      setLink(made.url);
      setLocal(made.local);
    }
    else toast.error(j.error ?? 'Could not make a link.');
  }
  async function revoke() {
    const ok = await confirmDialog({
      title: 'Stop sharing?',
      message: `The link stops working for ${props.ids.length === 1 ? 'this ad' : `these ${props.ids.length} ads`}. Sharing again makes a new link.`,
      confirmLabel: 'Stop sharing',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch('/api/static/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: props.ids, revoke: true }) }).catch(() => null);
    if (res?.ok) {
      setLink(null);
      toast.success('Sharing stopped — the link no longer works.');
      props.onRevoked?.();
    } else toast.error('Could not stop sharing.');
  }
  async function copy() {
    if (!link) return;
    await navigator.clipboard.writeText(link).catch(() => {});
    setCopied(true);
    toast.success('Link copied');
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <span className="relative inline-flex">
      <button type="button" onClick={() => void share()} disabled={busy || !props.ids.length} className={props.className ?? buttonClass('secondary', 'sm')}>
        {busy ? 'Sharing…' : (props.label ?? 'Share for review')}
      </button>
      {link && (
        <div className="absolute right-0 top-full z-30 mt-2 w-[440px] max-w-[calc(100vw-2rem)] animate-pop-in rounded-xl border border-line bg-surface p-3 shadow-pop">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link}
              aria-label="Review link"
              onFocus={(e) => e.target.select()}
              className="h-8 min-w-0 flex-1 rounded-control border border-line-strong bg-subtle px-2.5 font-mono text-[12.5px] text-ink-2 outline-none"
            />
            <Button size="sm" variant="primary" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className={cx('text-caption font-normal', local ? 'text-warn' : 'text-ink-3')}>{local ? LOCAL_ONLY_NOTE : 'Anyone who can reach this app can open it.'}</p>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" href={link} external>
                Open
              </Button>
              <Button size="sm" variant="ghost" className="text-danger hover:text-danger" onClick={() => void revoke()} title="Turn the link off">
                Stop sharing
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setLink(null)} aria-label="Close">
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </span>
  );
}

/** One exported size, as PNG or JPEG. */
export function DownloadLinks(props: { url: string; name: string; fresh: boolean }) {
  const cls = cx('font-medium underline-offset-2 hover:underline', props.fresh ? 'text-accent' : 'text-ink-3');
  const q = (format: string) => `/api/static/file?u=${encodeURIComponent(props.url)}&format=${format}&name=${encodeURIComponent(props.name)}`;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <a href={q('png')} className={cls}>
        PNG
      </a>
      <span className="text-ink-4">·</span>
      <a href={q('jpg')} className={cls}>
        JPG
      </a>
      {props.fresh ? null : <span className="text-ink-3">(older)</span>}
    </span>
  );
}

export interface StaticResults {
  impressions?: number;
  clicks?: number;
  ctr?: number;
  spend?: number;
  results?: number;
  costPerResult?: number;
  adName: string;
  importedAt: string;
}

/** Meta results in one line: CTR, cost per result, spend. */
export function ResultsLine(props: { r: StaticResults; best?: boolean }) {
  const { r } = props;
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption font-normal tabular-nums text-ink-2"
      title={`From Ads Manager: ${r.adName} · imported ${new Date(r.importedAt).toLocaleString()}`}
    >
      {props.best && <Badge tone="warn">Best CTR</Badge>}
      {r.ctr != null && <span>CTR {r.ctr}%</span>}
      {r.costPerResult != null && <span>· {r.costPerResult} / result</span>}
      {r.spend != null && <span>· spent {r.spend}</span>}
      {r.impressions != null && <span className="text-ink-3">· {r.impressions.toLocaleString()} impr.</span>}
    </p>
  );
}

export interface StaticReview {
  status: 'approved' | 'changes';
  comment: string;
  by: string;
  at: string;
}

export function ReviewBadge({ review }: { review: StaticReview }) {
  return (
    <Badge
      tone={review.status === 'approved' ? 'success' : 'warn'}
      title={`${review.by} · ${new Date(review.at).toLocaleString()}${review.comment ? `\n“${review.comment}”` : ''}`}
    >
      {review.status === 'approved' ? 'Approved' : 'Changes asked'}
    </Badge>
  );
}

/** A fix the check proposed: what it changes, a look at it, and Apply / Dismiss. Nothing is saved until Apply. */
export function FixProposal(props: { changes: string[]; preview: React.ReactNode; busy: boolean; onApply: () => void; onDismiss: () => void }) {
  return (
    <div className="mb-6 rounded-card border border-accent-line bg-accent-soft p-5">
      <p className="text-subsection text-violet-900">Proposed fix — not applied yet</p>
      <div className="mt-3 grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
        <div className="min-w-0">{props.preview}</div>
        <div className="min-w-0">
          <ul className="list-disc space-y-1 pl-5 text-secondary text-ink">
            {props.changes.length ? props.changes.map((c, i) => <li key={i} className="break-words">{c}</li>) : <li>No change needed.</li>}
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" onClick={props.onApply} disabled={props.busy}>
              {props.busy ? 'Applying…' : 'Apply and render'}
            </Button>
            <Button onClick={props.onDismiss} disabled={props.busy}>
              Dismiss
            </Button>
          </div>
          <p className="mt-2 text-caption font-normal text-ink-3">Apply is one undo step (Undo brings the current design back).</p>
        </div>
      </div>
    </div>
  );
}
