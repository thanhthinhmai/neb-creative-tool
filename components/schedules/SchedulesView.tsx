'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Checkbox, Empty, Field, Input, Modal, Notice, Segmented, Select, Switch, Textarea, confirmDialog, toast } from '@/components/ui';
import { AutoRefresh } from '@/components/videos/AutoRefresh';
import { DAY_SHORT } from '@/lib/schedules/when';
import { KIND_LABEL, type BatchConfig, type CloneConfig, type Product, type ScanConfig } from '@/lib/schedules/types';
import type { ScheduleKind, ScheduleTiming } from '@/lib/db/schema';
import { PLATFORM_LABEL, PLATFORMS, type Platform } from '@/lib/channels/platform';

export interface ScheduleRunItem {
  id: string;
  trigger: 'clock' | 'now' | 'missed';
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
  running: boolean;
  runs: ScheduleRunItem[];
}
export interface ScheduleChoices {
  templates: { id: string; name: string }[];
  channels: { id: string; platform: Platform; kind: 'own' | 'competitor'; label: string }[];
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

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const j = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {};
  return { ok: Boolean(res?.ok), error: j.error };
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
    return `Scans ${who}${c.platforms?.length ? ` on ${c.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}` : ''}`;
  }
  if (s.kind === 'batch') {
    const c = s.config as unknown as BatchConfig;
    const t = choices.templates.find((x) => x.id === c.templateId)?.name ?? 'a deleted template';
    return `${c.perRun} video${c.perRun === 1 ? '' : 's'} a run from “${t}”, ${c.products.length} product${c.products.length === 1 ? '' : 's'} in turn${c.channelIds?.length ? ` · for ${c.channelIds.map(name).join(', ')}` : ''}`;
  }
  const c = s.config as unknown as CloneConfig;
  const from = c.sourceIds?.length ? c.sourceIds.map(name).join(', ') : 'every competitor';
  return `Up to ${c.perRun} clone${c.perRun === 1 ? '' : 's'} a run of ×${c.minScore}+ outliers from ${from}, posted in the last ${c.withinDays} day${c.withinDays === 1 ? '' : 's'} · ${c.products.length} product${c.products.length === 1 ? '' : 's'} in turn${c.scanFirst ? ' · scans them first' : ''}`;
}

/** /schedules: the list, with Run now, on/off, edit and delete for the owner. */
export function SchedulesView({ items, choices, builtInScan, canEdit }: { items: ScheduleItem[]; choices: ScheduleChoices; builtInScan: boolean; canEdit: boolean }) {
  const [editing, setEditing] = useState<ScheduleItem | 'new' | null>(null);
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
          {items.length ? `${items.length} schedule${items.length === 1 ? '' : 's'} · ${items.filter((s) => s.enabled).length} on` : 'No schedules yet'} · times in {choices.tz}
        </p>
        {canEdit && (
          <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
            + New schedule
          </Button>
        )}
      </div>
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
          appear. Videos stop at their frame review, so nothing is spent on clips before you approve.
        </Empty>
      ) : (
        <div className="space-y-3">
          {items.map((s) => (
            <ScheduleCard key={s.id} s={s} choices={choices} canEdit={canEdit} onEdit={() => setEditing(s)} />
          ))}
        </div>
      )}
      {editing && <ScheduleDialog item={editing === 'new' ? null : editing} choices={choices} onClose={() => setEditing(null)} />}
    </>
  );
}

function ScheduleCard({ s, choices, canEdit, onEdit }: { s: ScheduleItem; choices: ScheduleChoices; canEdit: boolean; onEdit: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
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
        message: s.kind === 'batch' ? 'It starts the next videos of its list now. Each stops at its frame review: only frames are drawn before you approve.' : 'It clones the new outliers it finds now. Each video stops at its frame review: only frames are drawn before you approve.',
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
            <Button size="sm" variant="ghost" onClick={onEdit}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove()}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {s.runs.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
          {runs.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start gap-2 text-caption">
              <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              <span className="whitespace-nowrap text-ink-3">
                {fmt(r.startedAt)}
                {r.trigger === 'now' ? ' · Run now' : r.trigger === 'missed' ? ' · late' : ''}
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
  const [products, setProducts] = useState(productsText((batch.products ?? clone.products) as Product[] | undefined));
  const [perRun, setPerRun] = useState(String(batch.perRun ?? clone.perRun ?? 1));
  const [tagIds, setTagIds] = useState<string[]>((batch.channelIds ?? clone.channelIds ?? []) as string[]);
  const [sourceIds, setSourceIds] = useState<string[]>(clone.sourceIds ?? []);
  const [minScore, setMinScore] = useState(String(clone.minScore ?? 3));
  const [withinDays, setWithinDays] = useState(String(clone.withinDays ?? 7));
  const [scanFirst, setScanFirst] = useState(clone.scanFirst ?? false);
  const [busy, setBusy] = useState(false);
  const ours = choices.channels.filter((c) => c.kind === 'own');
  const rivals = choices.channels.filter((c) => c.kind === 'competitor');
  const parsed = parseProducts(products);

  async function save() {
    const timing = mode === 'every' ? { mode, everyHours: Number(every), tz } : { mode, times: times.split(/[,\s]+/).filter(Boolean), days, tz };
    const config =
      kind === 'scan'
        ? { scope, platforms, channelIds: [] }
        : kind === 'batch'
          ? { templateId, products: parsed, perRun: Number(perRun), channelIds: tagIds, adKind: null }
          : { sourceIds, minScore: Number(minScore), withinDays: Number(withinDays), perRun: Number(perRun), products: parsed, channelIds: tagIds, adKind: null, scanFirst };
    const body = { name: name.trim() || KIND_LABEL[kind], kind, timing, config };
    setBusy(true);
    const r = item ? await send(`/api/schedules/${item.id}`, 'PATCH', body) : await send('/api/schedules', 'POST', body);
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Could not save.');
    toast.success(item ? 'Schedule saved.' : 'Schedule added.');
    onClose();
    router.refresh();
  }

  const productsField = (
    <Field
      label="Products, one a line, in turn"
      hint={`Name | link to its page (Etsy, Shopify, any page): photos and facts are read from it. ${parsed.length ? `${parsed.length} product${parsed.length === 1 ? '' : 's'}.` : ''}`}
    >
      <Textarea rows={4} value={products} onChange={(e) => setProducts(e.target.value)} placeholder={'Dodgers Día de los Muertos jersey | https://shop.example.com/products/dodgers-dia\nPink Dodgers jersey | https://…'} className="font-mono text-[12.5px]" />
    </Field>
  );

  return (
    <Modal
      open
      onClose={onClose}
      width={640}
      title={item ? `Edit “${item.name}”` : 'New schedule'}
      footer={
        <>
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
            <Group label="From which competitors" hint="None ticked = every competitor.">
              <ChannelPicks list={rivals} picked={sourceIds} onChange={setSourceIds} empty="No competitor yet: add one in Channels › Competitors." />
            </Group>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Outlier at least (×median)">
                <Input controlSize="sm" type="number" min={1.5} step={0.5} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
              </Field>
              <Field label="Posted in the last (days)">
                <Input controlSize="sm" type="number" min={1} max={60} value={withinDays} onChange={(e) => setWithinDays(e.target.value)} />
              </Field>
              <Field label="Clones per run">
                <Input controlSize="sm" type="number" min={1} max={5} value={perRun} onChange={(e) => setPerRun(e.target.value)} />
              </Field>
            </div>
            <Checkbox label="Scan those competitors first, for the newest outliers" checked={scanFirst} onChange={(e) => setScanFirst(e.target.checked)} />
            {productsField}
            <p className="text-caption text-ink-3">An outlier is cloned once: never again by this schedule, and not when a video of ours already clones it.</p>
          </>
        )}

        {kind !== 'scan' && (
          <Group label="For our channels (optional)" hint="Each video is tagged for these channels, so it shows in their To post list.">
            <ChannelPicks list={ours} picked={tagIds} onChange={setTagIds} empty="No channel of ours yet." />
          </Group>
        )}
        {kind !== 'scan' && (
          <Notice tone="info">Each video stops at its frame review: only its frames are drawn by itself, and nothing is spent on clips before you approve them.</Notice>
        )}
      </div>
    </Modal>
  );
}
