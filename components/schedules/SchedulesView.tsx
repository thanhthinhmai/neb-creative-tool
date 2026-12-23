'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Checkbox, Empty, Field, Input, Menu, Modal, Notice, Segmented, Select, Switch, Textarea, confirmDialog, toast } from '@/components/ui';
import { AutoRefresh } from '@/components/videos/AutoRefresh';
import { LibraryPicker, type LibraryItem } from '@/components/products/LibraryPicker';
import { DAY_SHORT } from '@/lib/schedules/when';
import { KIND_LABEL, READY_DEFAULT, type BatchConfig, type CloneConfig, type Limits, type Product, type ScanConfig } from '@/lib/schedules/types';
import type { ScheduleKind, ScheduleTiming } from '@/lib/db/schema';
import { PLATFORM_LABEL, PLATFORMS, type Platform } from '@/lib/channels/platform';

export interface ScheduleRunItem {
  id: string;
  trigger: 'clock' | 'now' | 'missed' | 'picked';
  status: 'running' | 'ok' | 'failed' | 'skipped';
  message: string | null;
  batchId: string | null;
  startedAt: string;
  finishedAt: string | null;
}
export interface ScheduleItem {
  id: string;
  name: string;
  kind: ScheduleKind;
  enabled: boolean;
  timing: ScheduleTiming;
  when: string;
  config: Record<string, unknown>;
  nextRunAt: string | null;
  lastRunAt: string | null;
  pausedUntil: string | null;
  running: boolean;
  runs: ScheduleRunItem[];
}
export interface ProposalItem {
  id: string;
  scheduleId: string;
  scheduleName: string;
  url: string;
  title: string;
  handle: string;
  platform: string;
  score: number | null;
  views: number | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  createdAt: string;
  products: (Product & { tags: string[] })[];
  suggested: number;
  matched: string[];
}
export type { LibraryItem } from '@/components/products/LibraryPicker';
export interface ScheduleChoices {
  templates: { id: string; name: string }[];
  channels: { id: string; platform: Platform; kind: 'own' | 'competitor'; label: string }[];
  library: LibraryItem[];
  /** Trends keywords (absent from older servers). */
  terms?: { id: string; term: string }[];
  tz: string;
}

const CLOCK_ICON = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

const fmt = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function inHow(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms < 60_000) return 'in a moment';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
}

const STATUS: Record<ScheduleRunItem['status'], { label: string; tone: 'neutral' | 'accent' | 'success' | 'warn' | 'danger' }> = {
  running: { label: 'Running', tone: 'accent' },
  ok: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'warn' },
};

async function send<T = Record<string, unknown>>(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const j = res ? ((await res.json().catch(() => ({}))) as T & { error?: string }) : ({} as T & { error?: string });
  return { ok: Boolean(res?.ok), error: j.error, data: j };
}

/** What a dry run says (lib/schedules/preview.ts). */
interface Preview {
  when: string;
  next: string[];
  summary: string;
  items: { title: string; detail?: string; href?: string }[];
  notes: string[];
  credits: number | null;
}

function PreviewDialog({ title, body, onClose }: { title: string; body: unknown; onClose: () => void }) {
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void send<Preview>('/api/schedules/preview', 'POST', body).then((r) => {
      if (!live) return;
      if (r.ok) setP(r.data);
      else setError(r.error ?? 'Could not work it out.');
    });
    return () => {
      live = false;
    };
  }, [body]);
  return (
    <Modal
      open
      onClose={onClose}
      width={600}
      title={`Dry run · ${title}`}
      description="What it would do at its next time, from what is known now. Nothing is scanned, made or paid for."
      footer={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {error ? (
        <Notice tone="warn">{error}</Notice>
      ) : !p ? (
        <p className="text-body text-ink-3">Working it out…</p>
      ) : (
        <div className="space-y-3">
          <p className="text-body text-ink">{p.summary}</p>
          {p.items.length > 0 && (
            <ul className="max-h-72 space-y-1.5 overflow-y-auto rounded-control border border-line p-2">
              {p.items.map((x, i) => (
                <li key={i} className="text-[13.5px]">
                  {x.href ? (
                    <a href={x.href} target="_blank" rel="noreferrer" className="text-ink hover:underline">
                      {x.title}
                    </a>
                  ) : (
                    <span className="text-ink">{x.title}</span>
                  )}
                  {x.detail && <span className="block truncate text-caption text-ink-3">{x.detail}</span>}
                </li>
              ))}
            </ul>
          )}
          {p.credits != null && p.credits > 0 && (
            <p className="text-[13.5px] text-ink-2">
              About <b className="font-medium text-ink">{Math.round(p.credits * 100) / 100} credits</b> for the whole videos, frames and clips; the clips only after you approve the frames.
            </p>
          )}
          {p.notes.map((n, i) => (
            <p key={i} className="text-caption text-ink-3">
              {n}
            </p>
          ))}
          <p className="text-caption text-ink-3">
            {p.when} · next {p.next.map(fmt).join(' · ')}
          </p>
        </div>
      )}
    </Modal>
  );
}

/** Pause until a day: it does not run by the clock before, then goes on by itself. */
function PauseDialog({ s, onClose }: { s: ScheduleItem; onClose: () => void }) {
  const router = useRouter();
  const [today] = useState(() => new Date());
  const day = (n: number) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const [until, setUntil] = useState(() => day(7));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const r = await send(`/api/schedules/${s.id}`, 'PATCH', { pausedUntil: until });
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not pause it.');
    toast.success('Paused: it goes on by itself on that day.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={`Pause “${s.name}”`}
      description={`It does not run by the clock until the start of that day (${s.timing.tz}), then goes on by itself. Run now still works.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !until}>
            {busy ? 'Pausing…' : 'Pause'}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Field label="Back on">
          <Input controlSize="sm" type="date" min={day(1)} value={until} onChange={(e) => setUntil(e.target.value)} className="w-44" />
        </Field>
        <div className="flex flex-wrap gap-1">
          {[
            ['Tomorrow', 1],
            ['In 3 days', 3],
            ['In a week', 7],
            ['In 2 weeks', 14],
          ].map(([label, n]) => (
            <Button key={label} size="sm" variant={until === day(n as number) ? 'primary' : 'secondary'} onClick={() => setUntil(day(n as number))}>
              {label}
            </Button>
          ))}
        </div>
      </div>
    </Modal>
  );
}


/** "Name | https://link" per line ↔ products. */
const productsText = (list: Product[] = []) => list.map((p) => (p.productName ? `${p.productName} | ${p.link}` : p.link)).join('\n');
function parseProducts(text: string): Product[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(.*?)\s*\|\s*(https?:\/\/\S+)\s*$/);
      if (m) return { productName: m[1].trim(), link: m[2] };
      const url = l.match(/https?:\/\/\S+/)?.[0] ?? '';
      return { productName: l.replace(url, '').replace(/[|\s]+$/, '').trim(), link: url };
    });
}

/** What a schedule does, in one line. */
function summary(s: ScheduleItem, choices: ScheduleChoices): string {
  const name = (id: string) => choices.channels.find((c) => c.id === id)?.label ?? 'a deleted channel';
  if (s.kind === 'scan') {
    const c = s.config as unknown as ScanConfig;
    if (c.channelIds?.length) return `Scans ${c.channelIds.map(name).join(', ')}`;
    const who = c.scope === 'own' ? 'our channels' : c.scope === 'competitor' ? 'competitors' : 'every channel';
    return `Scans ${who}${c.platforms?.length ? ` on ${c.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}` : ''}${c.terms ? ` · searches the Trends keywords${c.ready === 0 ? '' : `, keeps ${c.ready ?? READY_DEFAULT} ready to clone`}` : ''}`;
  }
  if (s.kind === 'batch') {
    const c = s.config as unknown as BatchConfig;
    const t = choices.templates.find((x) => x.id === c.templateId)?.name ?? 'a deleted template';
    return `${c.perRun} video${c.perRun === 1 ? '' : 's'} a run from “${t}”, ${c.products.length} product${c.products.length === 1 ? '' : 's'} in turn${c.channelIds?.length ? ` · for ${c.channelIds.map(name).join(', ')}` : ''}${limitsText(c)}`;
  }
  const c = s.config as unknown as CloneConfig;
  const term = (id: string) => choices.terms?.find((t) => t.id === id)?.term ?? 'a removed keyword';
  const from = [
    c.fromChannels !== false ? (c.sourceIds?.length ? c.sourceIds.map(name).join(', ') : 'every competitor') : '',
    c.fromTerms ? (c.termIds?.length ? `keywords ${c.termIds.map(term).join(', ')}` : 'every Trends keyword') : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const what = c.pick !== false ? `Offers up to ${c.perRun} outlier${c.perRun === 1 ? '' : 's'} a run for your pick` : `Clones up to ${c.perRun} outlier${c.perRun === 1 ? '' : 's'} a run`;
  return `${what}: ×${c.minScore}+ from ${from}, posted in the last ${c.withinDays} day${c.withinDays === 1 ? '' : 's'} · ${c.products.length} product${c.products.length === 1 ? '' : 's'}${c.scanFirst ? ' · scans them first' : ''}${c.pick !== false ? '' : limitsText(c)}`;
}

function limitsText(l: Partial<Limits>): string {
  const parts = [l.maxPerDay ? `${l.maxPerDay} a day` : null, l.maxPerWeek ? `${l.maxPerWeek} in 7 days` : null].filter(Boolean);
  return `${parts.length ? ` · at most ${parts.join(', ')}` : ''}${l.maxWaiting ? ` · holds back at ${l.maxWaiting} waiting` : ''}`;
}

/** /schedules: the list, with Run now, on/off, edit and delete for the owner. */
export function SchedulesView({
  items,
  choices,
  builtInScan,
  proposals,
  maxPerDay,
  canEdit,
}: {
  items: ScheduleItem[];
  choices: ScheduleChoices;
  builtInScan: boolean;
  proposals: ProposalItem[];
  maxPerDay: number | null;
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<ScheduleItem | 'new' | null>(null);
  const [capOpen, setCapOpen] = useState(false);
  const running = items.some((s) => s.running || s.runs[0]?.status === 'running');
  return (
    <>
      <AutoRefresh active={running} />
      {builtInScan && (
        <Notice tone="info" className="mb-4" title="Channels are scanned once a day by the app">
          Every channel not scanned for a day is scanned by itself, a few every half hour while the app runs. Add a <b>Scan channels</b> schedule to choose the times
          instead: once one is on, the built-in scan stops.
        </Notice>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13.5px] text-ink-3">
          {items.length ? `${items.length} schedule${items.length === 1 ? '' : 's'} · ${items.filter((s) => s.enabled).length} on` : 'No schedules yet'} · times in {choices.tz} ·{' '}
          {maxPerDay ? `all schedules: at most ${maxPerDay} videos a day` : 'no daily limit for all schedules'}
        </p>
        {canEdit && (
          <Button size="sm" variant="ghost" onClick={() => setCapOpen(true)}>
            Daily limit
          </Button>
        )}
        {canEdit && (
          <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
            + New schedule
          </Button>
        )}
      </div>
      {proposals.length > 0 && <Proposals list={proposals} canEdit={canEdit} />}
      {items.length === 0 ? (
        <Empty
          icon={CLOCK_ICON}
          title="Nothing runs by itself yet"
          action={
            canEdit ? (
              <Button variant="primary" onClick={() => setEditing('new')}>
                New schedule
              </Button>
            ) : undefined
          }
        >
          Scan channels at the hours you pick, make a batch from a template every morning for the next products in your list, or clone competitors’ new outliers as they
          appear. Videos stop at their frame review, so nothing is spent on clips before you approve — unless Autopilot is on and every frame passes QC.
        </Empty>
      ) : (
        <div className="space-y-3">
          {items.map((s) => (
            <ScheduleCard key={s.id} s={s} choices={choices} canEdit={canEdit} onEdit={() => setEditing(s)} />
          ))}
        </div>
      )}
      {editing && <ScheduleDialog item={editing === 'new' ? null : editing} choices={choices} onClose={() => setEditing(null)} />}
      {capOpen && <CapDialog value={maxPerDay} onClose={() => setCapOpen(false)} />}
    </>
  );
}

/** The limit for all schedules together: videos a day. */
function CapDialog({ value, onClose }: { value: number | null; onClose: () => void }) {
  const router = useRouter();
  const [v, setV] = useState(value ? String(value) : '');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const r = await send('/api/schedules/settings', 'PATCH', { maxPerDay: v.trim() ? Number(v) : null });
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not save.');
    toast.success(v.trim() ? `At most ${v} videos a day for all schedules.` : 'No daily limit for all schedules.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Daily limit for all schedules"
      description="Videos all batch and clone schedules may start together in a day. A run over it starts fewer, or none, and tells you. Outliers you pick yourself are never held back."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <Field label="Videos a day, at most" hint="Empty = no limit.">
        <Input controlSize="sm" type="number" min={1} max={500} value={v} onChange={(e) => setV(e.target.value)} className="w-32" />
      </Field>
    </Modal>
  );
}

/** Outliers clone schedules found, waiting for a product to be picked: Clone or Dismiss. */
function Proposals({ list, canEdit }: { list: ProposalItem[]; canEdit: boolean }) {
  return (
    <section className="mb-5">
      <h2 className="mb-1 text-[15px] font-medium text-ink">
        Outliers waiting for your pick · {list.length}
      </h2>
      <p className="mb-3 text-caption text-ink-3">Pick the product each one is cloned for. Nothing is made until you press Clone; the clone stops at its frame review like any video, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {list.map((p) => (
          <ProposalCard key={p.id} p={p} canEdit={canEdit} />
        ))}
      </div>
    </section>
  );
}

function ProposalCard({ p, canEdit }: { p: ProposalItem; canEdit: boolean }) {
  const router = useRouter();
  const [product, setProduct] = useState(String(p.suggested));
  const [busy, setBusy] = useState<string | null>(null);
  async function act(action: 'clone' | 'dismiss') {
    setBusy(action);
    const r = await send(`/api/schedules/proposals/${p.id}`, 'POST', action === 'clone' ? { action, productIndex: Number(product) } : { action });
    setBusy(null);
    if (!r.ok) return toast.error(r.error ?? 'Could not do it.');
    toast.success(action === 'clone' ? 'Cloning: it stops at its frame review, unless Autopilot approves frames that pass QC.' : 'Dismissed: it will not be offered again.');
    router.refresh();
  }
  const score = p.score != null ? `×${Math.round(p.score * 10) / 10}` : '';
  return (
    <article className="flex gap-3 rounded-card border border-line bg-surface p-3">
      <a href={p.url} target="_blank" rel="noreferrer" className="block h-32 w-[72px] shrink-0 overflow-hidden rounded-control bg-subtle">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {p.thumbnailUrl && <img src={p.thumbnailUrl} alt="" className="size-full object-cover" referrerPolicy="no-referrer" />}
      </a>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {score && <Badge tone="accent">{score}</Badge>}
          <span className="truncate text-caption text-ink-3">
            {p.handle} · {PLATFORM_LABEL[p.platform as Platform] ?? p.platform}
            {p.views != null ? ` · ${p.views.toLocaleString()} views` : ''}
          </span>
        </div>
        <a href={p.url} target="_blank" rel="noreferrer" className="line-clamp-2 text-[13.5px] text-ink hover:underline" title={p.title}>
          {p.title || 'Untitled video'}
        </a>
        <p className="truncate text-caption text-ink-3">
          {p.publishedAt ? `Posted ${fmt(p.publishedAt).replace(/, \d\d:\d\d$/, '')} · ` : ''}from “{p.scheduleName}”
        </p>
        {canEdit && (
          <div className="space-y-1.5">
            <Select controlSize="sm" value={product} onChange={(e) => setProduct(e.target.value)} aria-label="Product" className="w-full">
              {p.products.map((x, i) => (
                <option key={i} value={i}>
                  {x.productName || x.link}
                </option>
              ))}
            </Select>
            {String(p.suggested) === product && p.matched.length > 0 && <p className="text-caption text-ink-3">Matches “{p.matched.join('”, “')}” in its title</p>}
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="primary" disabled={busy !== null || !p.products.length} onClick={() => void act('clone')}>
                {busy === 'clone' ? 'Starting…' : 'Clone'}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act('dismiss')}>
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

function ScheduleCard({ s, choices, canEdit, onEdit }: { s: ScheduleItem; choices: ScheduleChoices; canEdit: boolean; onEdit: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const [dry, setDry] = useState(false);
  const [pausing, setPausing] = useState(false);
  const dryBody = useMemo(() => ({ id: s.id }), [s.id]);
  const last = s.runs[0];
  const isRunning = s.running || last?.status === 'running';
  async function toggle(on: boolean) {
    setBusy(true);
    const r = await send(`/api/schedules/${s.id}`, 'PATCH', { enabled: on });
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not change it.');
    router.refresh();
  }
  async function runNow() {
    if (s.kind !== 'scan') {
      const ok = await confirmDialog({
        title: `Run “${s.name}” now?`,
        message: s.kind === 'batch' ? 'It starts the next videos of its list now. Each stops at its frame review: only frames are drawn before you approve, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.' : 'It clones the new outliers it finds now. Each video stops at its frame review: only frames are drawn before you approve, unless Autopilot (Settings › QC & auto-fix) approves its frames once they all pass QC.',
        confirmLabel: 'Run now',
      });
      if (!ok) return;
    }
    setBusy(true);
    const r = await send(`/api/schedules/${s.id}/run`, 'POST');
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not run it.');
    toast.success('Running.');
    router.refresh();
  }
  async function resume() {
    const r = await send(`/api/schedules/${s.id}`, 'PATCH', { pausedUntil: null });
    if (!r.ok) return toast.error(r.error ?? 'Could not change it.');
    toast.success('Back on: it runs at its next time.');
    router.refresh();
  }
  async function duplicate() {
    const r = await send(`/api/schedules/${s.id}/duplicate`, 'POST');
    if (!r.ok) return toast.error(r.error ?? 'Could not copy it.');
    toast.success('Copied: the copy is off. Change it, then turn it on.');
    router.refresh();
  }
  async function remove() {
    const ok = await confirmDialog({ title: `Delete “${s.name}”?`, message: 'It stops running. Videos and batches it already started stay.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const r = await send(`/api/schedules/${s.id}`, 'DELETE');
    if (!r.ok) return toast.error(r.error ?? 'Could not delete it.');
    toast.success('Schedule deleted.');
    router.refresh();
  }
  const runs = all ? s.runs : s.runs.slice(0, 3);
  return (
    <article className="rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-[320px]">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <Badge>{KIND_LABEL[s.kind]}</Badge>
            {!s.enabled && <Badge tone="warn">Off</Badge>}
            {s.enabled && s.pausedUntil && <Badge tone="warn">Paused until {fmt(s.pausedUntil).replace(/, \d\d:\d\d$/, '')}</Badge>}
            {isRunning && (
              <Badge tone="accent" pulse>
                Running
              </Badge>
            )}
          </div>
          <h3 className="text-[15px] font-medium text-ink">{s.name}</h3>
          <p className="text-secondary text-ink-2">{summary(s, choices)}</p>
          <p className="mt-1 text-caption text-ink-3">
            {s.when}
            {s.enabled && s.nextRunAt ? ` · next ${fmt(s.nextRunAt)} (${inHow(s.nextRunAt)})` : s.enabled ? '' : ' · off: it does not run'}
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <Switch checked={s.enabled} onChange={(on) => void toggle(on)} disabled={busy} label={s.enabled ? 'On' : 'Off'} />
            <Button size="sm" variant="secondary" onClick={() => void runNow()} disabled={busy || isRunning}>
              Run now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDry(true)}>
              Dry run
            </Button>
            <Button size="sm" variant="ghost" onClick={onEdit}>
              Edit
            </Button>
            <Menu
              label="More"
              items={[
                s.pausedUntil ? { label: 'Resume now', onSelect: () => void resume() } : { label: 'Pause until…', onSelect: () => setPausing(true), disabled: !s.enabled },
                { label: 'Duplicate', onSelect: () => void duplicate() },
                'divider',
                { label: 'Delete', danger: true, onSelect: () => void remove() },
              ]}
            />
          </div>
        )}
        {!canEdit && (
          <Button size="sm" variant="ghost" onClick={() => setDry(true)}>
            Dry run
          </Button>
        )}
      </div>
      {dry && <PreviewDialog title={s.name} body={dryBody} onClose={() => setDry(false)} />}
      {pausing && <PauseDialog s={s} onClose={() => setPausing(false)} />}
      {s.runs.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
          {runs.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start gap-2 text-caption">
              <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              <span className="whitespace-nowrap text-ink-3">
                {fmt(r.startedAt)}
                {r.trigger === 'now' ? ' · Run now' : r.trigger === 'missed' ? ' · late' : r.trigger === 'picked' ? ' · picked by you' : ''}
              </span>
              <span className="min-w-0 flex-1 basis-[260px] whitespace-pre-line text-ink-2">{r.message ?? (r.status === 'running' ? 'Working…' : '')}</span>
              {r.batchId && (
                <Link href={`/create/batch/${r.batchId}`} className="whitespace-nowrap text-accent hover:underline">
                  Open batch →
                </Link>
              )}
            </li>
          ))}
          {s.runs.length > 3 && (
            <li>
              <button type="button" className="text-caption text-ink-3 hover:text-ink hover:underline" onClick={() => setAll(!all)}>
                {all ? 'Show fewer' : `Show the last ${s.runs.length} runs`}
              </button>
            </li>
          )}
        </ul>
      )}
    </article>
  );
}

/** Like Field, for several controls: a group, not a label (a label would send every click to its first control). */
function Group({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={typeof label === 'string' ? label : undefined}>
      <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">{label}</span>
      {children}
      {hint ? <span className="mt-1.5 block text-[13px] text-ink-3">{hint}</span> : null}
    </div>
  );
}

const KINDS: { id: ScheduleKind; label: string }[] = [
  { id: 'scan', label: 'Scan channels' },
  { id: 'batch', label: 'Batch from a template' },
  { id: 'clone_outliers', label: 'Clone new outliers' },
];

function ChannelPicks({ list, picked, onChange, empty }: { list: ScheduleChoices['channels']; picked: string[]; onChange: (ids: string[]) => void; empty: string }) {
  if (!list.length) return <p className="text-caption text-ink-3">{empty}</p>;
  return (
    <div className="grid max-h-40 gap-1 overflow-y-auto rounded-control border border-line p-2 sm:grid-cols-2">
      {list.map((c) => (
        <Checkbox
          key={c.id}
          label={
            <span className="truncate">
              {c.label} <span className="text-ink-3">· {PLATFORM_LABEL[c.platform]}</span>
            </span>
          }
          checked={picked.includes(c.id)}
          onChange={(e) => onChange(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))}
        />
      ))}
    </div>
  );
}

/** Add or change a schedule. */
function ScheduleDialog({ item, choices, onClose }: { item: ScheduleItem | null; choices: ScheduleChoices; onClose: () => void }) {
  const router = useRouter();
  const [kind, setKind] = useState<ScheduleKind>(item?.kind ?? 'scan');
  const [name, setName] = useState(item?.name ?? '');
  const t = item?.timing;
  const [mode, setMode] = useState<'times' | 'every'>(t?.mode ?? 'times');
  const [times, setTimes] = useState((t?.times ?? ['08:00']).join(', '));
  const [days, setDays] = useState<number[]>(t?.days ?? []);
  const [every, setEvery] = useState(String(t?.everyHours ?? 6));
  const [tz, setTz] = useState(t?.tz ?? choices.tz);
  const cfg = (item?.config ?? {}) as Record<string, unknown>;
  const scan = cfg as unknown as Partial<ScanConfig>;
  const batch = cfg as unknown as Partial<BatchConfig>;
  const clone = cfg as unknown as Partial<CloneConfig>;
  const [scope, setScope] = useState<ScanConfig['scope']>(scan.scope ?? 'all');
  const [platforms, setPlatforms] = useState<Platform[]>(scan.platforms ?? []);
  const [templateId, setTemplateId] = useState(batch.templateId ?? choices.templates[0]?.id ?? '');
  // A product picked from the library shows as it is there now.
  const [products, setProducts] = useState(() =>
    productsText(((batch.products ?? clone.products ?? []) as Product[]).map((p) => {
      const l = p.productId ? choices.library.find((x) => x.id === p.productId) : undefined;
      return l ? { productName: l.productName || p.productName, link: l.link } : p;
    })),
  );
  const [match, setMatch] = useState<CloneConfig['match']>(clone.match ?? 'tags');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [dryBody, setDryBody] = useState<unknown>(null);
  const [perRun, setPerRun] = useState(String(batch.perRun ?? clone.perRun ?? 1));
  const [tagIds, setTagIds] = useState<string[]>((batch.channelIds ?? clone.channelIds ?? []) as string[]);
  const [sourceIds, setSourceIds] = useState<string[]>(clone.sourceIds ?? []);
  const [fromChannels, setFromChannels] = useState(clone.fromChannels ?? true);
  const [fromTerms, setFromTerms] = useState(clone.fromTerms ?? false);
  const [termIds, setTermIds] = useState<string[]>(clone.termIds ?? []);
  const [scanTerms, setScanTerms] = useState(scan.terms ?? false);
  const [ready, setReady] = useState(scan.ready ?? READY_DEFAULT);
  const terms = choices.terms ?? [];
  const [minScore, setMinScore] = useState(String(clone.minScore ?? 3));
  const [withinDays, setWithinDays] = useState(String(clone.withinDays ?? 7));
  const [scanFirst, setScanFirst] = useState(clone.scanFirst ?? false);
  const [pick, setPick] = useState(clone.pick ?? true);
  const lim = cfg as unknown as Partial<Limits>;
  const [maxDay, setMaxDay] = useState(lim.maxPerDay ? String(lim.maxPerDay) : '');
  const [maxWeek, setMaxWeek] = useState(lim.maxPerWeek ? String(lim.maxPerWeek) : '');
  const [maxWaiting, setMaxWaiting] = useState(item ? (lim.maxWaiting ? String(lim.maxWaiting) : '') : '5');
  const [busy, setBusy] = useState(false);
  const ours = choices.channels.filter((c) => c.kind === 'own');
  const rivals = choices.channels.filter((c) => c.kind === 'competitor');
  const parsed = parseProducts(products);
  // Lines whose link is in the library keep to it: its facts and tags are used, and a change there shows here.
  const linked = parsed.map((p) => ({ ...p, lib: choices.library.find((l) => l.link === p.link) }));
  const inLibrary = linked.filter((p) => p.lib);
  const tagged = inLibrary.filter((p) => p.lib!.tags.length);

  function build() {
    const timing = mode === 'every' ? { mode, everyHours: Number(every), tz } : { mode, times: times.split(/[,\s]+/).filter(Boolean), days, tz };
    const limits = { maxPerDay: maxDay.trim() || null, maxPerWeek: maxWeek.trim() || null, maxWaiting: maxWaiting.trim() || null };
    const list = linked.map(({ lib, ...p }) => (lib ? { ...p, productId: lib.id } : p));
    const config =
      kind === 'scan'
        ? { scope, platforms, channelIds: [], terms: scanTerms, ready }
        : kind === 'batch'
          ? { templateId, products: list, perRun: Number(perRun), channelIds: tagIds, adKind: null, ...limits }
          : { fromChannels, sourceIds, fromTerms, termIds, minScore: Number(minScore), withinDays: Number(withinDays), perRun: Number(perRun), products: list, match, channelIds: tagIds, adKind: null, scanFirst, pick, ...limits };
    return { name: name.trim() || KIND_LABEL[kind], kind, timing, config };
  }

  async function save() {
    const body = build();
    setBusy(true);
    const r = item ? await send(`/api/schedules/${item.id}`, 'PATCH', body) : await send('/api/schedules', 'POST', body);
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not save.');
    toast.success(item ? 'Schedule saved.' : 'Schedule added.');
    onClose();
    router.refresh();
  }

  const productsField = (
    <Group
      label={
        <span className="flex items-center gap-2">
          <span className="mr-auto">Products, one a line, in turn</span>
          <Button size="sm" variant="ghost" onClick={() => setLibraryOpen(true)}>
            + From the library
          </Button>
        </span>
      }
      hint={
        <>
          Name | link to its page (Etsy, Shopify, any page): photos and facts are read from it.{' '}
          {parsed.length ? `${parsed.length} product${parsed.length === 1 ? '' : 's'}${inLibrary.length ? `, ${inLibrary.length} from the library${tagged.length ? ` (${tagged.length} with tags)` : ''}` : ''}. ` : ''}
          <Link href="/products" className="underline" target="_blank">
            Product library
          </Link>
        </>
      }
    >
      <Textarea rows={4} value={products} onChange={(e) => setProducts(e.target.value)} aria-label="Products" placeholder={'Dodgers Día de los Muertos jersey | https://shop.example.com/products/dodgers-dia\nPink Dodgers jersey | https://…'} className="font-mono text-[12.5px]" />
    </Group>
  );

  return (
    <Modal
      open
      onClose={onClose}
      width={640}
      title={item ? `Edit “${item.name}”` : 'New schedule'}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => setDryBody({ ...build(), id: item?.id })} disabled={(kind !== 'scan' && !parsed.length) || (kind === 'batch' && !templateId)}>
            Dry run
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || (kind !== 'scan' && !parsed.length) || (kind === 'batch' && !templateId)}>
            {busy ? 'Saving…' : item ? 'Save' : 'Add schedule'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!item && (
          <Group label="What it does">
            <Segmented size="sm" options={KINDS} value={kind} onChange={setKind} />
          </Group>
        )}
        <Field label="Name">
          <Input controlSize="sm" value={name} onChange={(e) => setName(e.target.value)} placeholder={KIND_LABEL[kind]} />
        </Field>

        <Group label="When">
          <div className="space-y-2">
            <Segmented
              size="sm"
              options={[
                { id: 'times' as const, label: 'At set times' },
                { id: 'every' as const, label: 'Every few hours' },
              ]}
              value={mode}
              onChange={setMode}
            />
            {mode === 'times' ? (
              <>
                <Input controlSize="sm" value={times} onChange={(e) => setTimes(e.target.value)} placeholder="08:00, 20:00" aria-label="Times" />
                <div className="flex flex-wrap gap-1">
                  {DAY_SHORT.map((d, i) => (
                    <Button key={d} size="sm" variant={days.includes(i) ? 'primary' : 'secondary'} onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])}>
                      {d}
                    </Button>
                  ))}
                  <span className="self-center pl-1 text-caption text-ink-3">{days.length === 0 || days.length === 7 ? 'every day' : 'only these days'}</span>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2 text-body text-ink-2">
                Every
                <Input controlSize="sm" type="number" min={1} max={24} value={every} onChange={(e) => setEvery(e.target.value)} className="w-20" aria-label="Hours" />
                hours
              </div>
            )}
            <div className="flex items-center gap-2 text-caption text-ink-3">
              Time zone
              <Input controlSize="sm" value={tz} onChange={(e) => setTz(e.target.value)} className="w-56" aria-label="Time zone" />
            </div>
          </div>
        </Group>

        {kind === 'scan' && (
          <>
            <Group label="Which channels">
              <Segmented
                size="sm"
                options={[
                  { id: 'all' as const, label: 'All' },
                  { id: 'own' as const, label: 'Ours' },
                  { id: 'competitor' as const, label: 'Competitors' },
                ]}
                value={scope}
                onChange={setScope}
              />
            </Group>
            <Group label="Platforms" hint="None ticked = every platform. Instagram and Facebook through ScrapeCreators cost credits per scan.">
              <div className="flex flex-wrap gap-3">
                {PLATFORMS.map((p) => (
                  <Checkbox key={p} label={PLATFORM_LABEL[p]} checked={platforms.includes(p)} onChange={(e) => setPlatforms(e.target.checked ? [...platforms, p] : platforms.filter((x) => x !== p))} />
                ))}
              </div>
            </Group>
            <Group label="Keywords" hint={terms.length ? `${terms.length} followed on Channels › Trends. Each costs a ScrapeCreators credit per platform per search; while this is on, the app's own daily search stops.` : 'None followed yet: add them on Channels › Trends.'}>
              <Checkbox label="Also search the Trends keywords" checked={scanTerms} onChange={(e) => setScanTerms(e.target.checked)} />
            </Group>
            {scanTerms && (
              <Field label="Videos kept ready to clone" hint={ready ? 'Claude watches each video once before it is offered (your Claude account, about 7,000 tokens a video). Trends shows 3 at a time.' : 'No video is watched, and Trends has no Ready to clone.'}>
                <Select controlSize="sm" value={ready} onChange={(e) => setReady(Number(e.target.value))}>
                  {[...new Set([0, 1, 3, 5, 8, 12, ready])].sort((a, b) => a - b).map((n) => (
                    <option key={n} value={n}>
                      {n || 'Off'}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </>
        )}

        {kind === 'batch' && (
          <>
            <Field label="Template">
              {choices.templates.length ? (
                <Select controlSize="sm" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  {choices.templates.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <p className="text-caption text-ink-3">
                  No template yet: save one from a finished video (<Link href="/templates" className="underline">Templates</Link>).
                </p>
              )}
            </Field>
            {productsField}
            <Field label="Videos per run" hint="The next products of the list each run; after the last it starts again from the first.">
              <Input controlSize="sm" type="number" min={1} max={10} value={perRun} onChange={(e) => setPerRun(e.target.value)} className="w-24" />
            </Field>
          </>
        )}

        {kind === 'clone_outliers' && (
          <>
            <Group label="Take outliers from" hint="Keywords: videos their search found, scored against the median of that search (likes on Instagram).">
              <div className="space-y-2">
                <Checkbox label="Competitors' channels" checked={fromChannels} onChange={(e) => setFromChannels(e.target.checked)} />
                {fromChannels && (
                  <div className="pl-6">
                    <p className="mb-1 text-caption text-ink-3">None ticked = every competitor.</p>
                    <ChannelPicks list={rivals} picked={sourceIds} onChange={setSourceIds} empty="No competitor yet: add one in Channels › Competitors." />
                  </div>
                )}
                <Checkbox label="Keywords & hashtags (Trends)" checked={fromTerms} onChange={(e) => setFromTerms(e.target.checked)} />
                {fromTerms && (
                  <div className="pl-6">
                    {terms.length ? (
                      <>
                        <p className="mb-1 text-caption text-ink-3">None ticked = every keyword.</p>
                        <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto rounded-control border border-line p-2">
                          {terms.map((t) => (
                            <Checkbox key={t.id} label={t.term} checked={termIds.includes(t.id)} onChange={(e) => setTermIds(e.target.checked ? [...termIds, t.id] : termIds.filter((x) => x !== t.id))} />
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="text-caption text-ink-3">
                        No keyword yet: add them on <Link href="/channels?tab=trends" className="underline">Channels › Trends</Link>.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </Group>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Outlier at least (×median)">
                <Input controlSize="sm" type="number" min={1.5} step={0.5} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
              </Field>
              <Field label="Posted in the last (days)">
                <Input controlSize="sm" type="number" min={1} max={60} value={withinDays} onChange={(e) => setWithinDays(e.target.value)} />
              </Field>
              <Field label="Outliers per run">
                <Input controlSize="sm" type="number" min={1} max={5} value={perRun} onChange={(e) => setPerRun(e.target.value)} />
              </Field>
            </div>
            <Checkbox label={fromTerms ? 'Scan those competitors and search those keywords first, for the newest outliers' : 'Scan those competitors first, for the newest outliers'} checked={scanFirst} onChange={(e) => setScanFirst(e.target.checked)} />
            <Group label="When it finds outliers" hint={pick ? 'They wait at the top of Schedules: pick a product for each and press Clone, or Dismiss. Nothing is made before.' : 'Cloned at once for the next products in turn, within the limits below.'}>
              <Segmented
                size="sm"
                options={[
                  { id: 'pick' as const, label: 'Ask me to pick' },
                  { id: 'auto' as const, label: 'Clone at once' },
                ]}
                value={pick ? 'pick' : 'auto'}
                onChange={(v) => setPick(v === 'pick')}
              />
            </Group>
            {productsField}
            <Group
              label="Which product for each outlier"
              hint={match === 'tags' ? 'A product whose tags (Product library) appear in the video’s title, like “Dodgers” or “Día de los Muertos”; else the next in turn.' : 'The next product in turn, whatever the video is about.'}
            >
              <Segmented
                size="sm"
                options={[
                  { id: 'tags' as const, label: 'By its tags, then in turn' },
                  { id: 'turn' as const, label: 'In turn' },
                ]}
                value={match}
                onChange={setMatch}
              />
            </Group>
            <p className="text-caption text-ink-3">An outlier is cloned once: never again by this schedule, and not when a video of ours already clones it.</p>
          </>
        )}

        {kind !== 'scan' && (
          <Group label="For our channels (optional)" hint="Each video is tagged for these channels, so it shows in their To post list.">
            <ChannelPicks list={ours} picked={tagIds} onChange={setTagIds} empty="No channel of ours yet." />
          </Group>
        )}
        {(kind === 'batch' || (kind === 'clone_outliers' && !pick)) && (
          <Group label="Limits" hint="Empty = no limit. A run over a limit starts fewer videos, or none, and tells you (Settings › Notifications › Schedules).">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Videos a day, at most">
                <Input controlSize="sm" type="number" min={1} value={maxDay} onChange={(e) => setMaxDay(e.target.value)} />
              </Field>
              <Field label="Videos in 7 days, at most">
                <Input controlSize="sm" type="number" min={1} value={maxWeek} onChange={(e) => setMaxWeek(e.target.value)} />
              </Field>
              <Field label="Hold back while waiting" hint="Its videos not yet past their frame review.">
                <Input controlSize="sm" type="number" min={1} value={maxWaiting} onChange={(e) => setMaxWaiting(e.target.value)} />
              </Field>
            </div>
          </Group>
        )}
        {kind !== 'scan' && (
          <Notice tone="info">Each video stops at its frame review: only its frames are drawn by itself, and nothing is spent on clips before you approve them — unless Autopilot (Settings › QC &amp; auto-fix) is on and every frame passes QC.</Notice>
        )}
      </div>
      {libraryOpen && (
        <LibraryPicker
          library={choices.library}
          have={parsed.map((p) => p.link)}
          onClose={() => setLibraryOpen(false)}
          onAdd={(list) => setProducts((t) => [t.trim(), productsText(list)].filter(Boolean).join('\n'))}
        />
      )}
      {dryBody != null && <PreviewDialog title={name.trim() || KIND_LABEL[kind]} body={dryBody} onClose={() => setDryBody(null)} />}
    </Modal>
  );
}
