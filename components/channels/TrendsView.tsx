'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Checkbox, Empty, IconButton, Input, Menu, Modal, Notice, Segmented, Select, Spinner, Table, Td, Th, toast } from '@/components/ui';
import { ago, compact } from '@/lib/channels/format';
import { TREND_PLATFORMS, TREND_PLATFORM_LABEL, type TrendPlatform } from '@/lib/trends/platforms';
import type { SoundItem, TermItem, TrendItem } from '@/lib/trends/store';
import { KEYWORD_PLATFORMS, type KeywordIdea, type ReadyPair } from '@/lib/sales/trends';
import { PickBestSeller, type VideoToClone } from './PickBestSeller';
import { ReadyPairs } from './ReadyPairs';
import { MORE_ICON, send } from './shared';

/**
 * Channels › Trends: videos rising in the niche, from the competitors we watch
 * and from the words and #hashtags we follow (searched through ScrapeCreators),
 * each with a way to make a video from it: Clone, offer to a clone schedule,
 * watch the channel. Sounds: the ones those videos use most.
 */

type View = 'all' | 'channels' | 'keywords' | 'sounds';
interface Data {
  items: TrendItem[];
  terms: TermItem[];
  sounds: SoundItem[];
  searchReady: boolean;
  worthCopying: string[];
  keywords: { ideas: KeywordIdea[]; stale: { id: string; term: string; orders: number }[] };
  /** Videos each with the best seller it suits. */
  pairs: ReadyPair[];
  /** Sales are read: Clone asks which best seller it is for. */
  selling: boolean;
}
/** Opens the choice of a best seller; undefined while no sales are read: Clone goes straight to Create. */
type OnClone = ((v: VideoToClone) => void) | undefined;
const createHref = (url: string) => `/create?link=${encodeURIComponent(url)}`;

const PLATFORM_NAME: Record<string, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
  facebook: 'Facebook',
};
const duration = (s: number | null) => (s == null ? null : s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}s`);
const x10 = (n: number | null) => (n == null ? '–' : `${Math.round(n * 10) / 10}×`);

export function TrendsView() {
  const [view, setView] = useState<View>('all');
  const [days, setDays] = useState('7');
  const [min, setMin] = useState('3');
  const [data, setData] = useState<Data | null>(null);
  const [only, setOnly] = useState<'all' | 'product'>('product');
  const [filters, setFilters] = useState(false);
  const [editing, setEditing] = useState(false);
  const [cloning, setCloning] = useState<VideoToClone | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [offering, setOffering] = useState<TrendItem | null>(null);

  const load = useCallback(async () => {
    const source = view === 'sounds' ? 'keywords' : view;
    const r = await fetch(`/api/trends?source=${source}&days=${days}&min=${min}`, { cache: 'no-store' }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (!r?.ok || !j) return setError(String(j?.error ?? 'Could not load Trends.'));
    setError(null);
    setData(j as Data);
  }, [view, days, min]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  // While searches run after "Search now" or a new keyword, the list is read again now and then.
  const pending = Boolean(data?.terms.some((t) => !t.lastScanAt)) || searching;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [pending, load]);

  async function searchNow() {
    setSearching(true);
    const { ok, j } = await send('/api/trends/scan', 'POST');
    if (!ok) {
      setSearching(false);
      return toast.error(String(j.error ?? 'Could not start the search.'));
    }
    toast.success(`Searching ${j.terms} keyword${j.terms === 1 ? '' : 's'} (${j.requests} ScrapeCreators credit${j.requests === 1 ? '' : 's'}). The list fills in over a minute or two.`);
    setTimeout(() => setSearching(false), 120_000);
  }

  async function hide(it: { url: string }) {
    const { ok, j } = await send('/api/trends/hide', 'POST', { url: it.url });
    if (!ok) return toast.error(String(j.error ?? 'Could not hide it.'));
    void load();
    toast('Hidden from Trends.', {
      action: {
        label: 'Undo',
        onClick: () => void send('/api/trends/hide', 'DELETE', { url: it.url }).then(() => load()),
      },
    });
  }

  async function watch(it: TrendItem) {
    if (!it.authorUrl) return;
    const { ok, j } = await send('/api/channels', 'POST', {
      url: it.authorUrl,
      kind: 'competitor',
    });
    if (!ok) return toast.error(String(j.error ?? 'Could not add the channel.'));
    toast.success(`${it.handle} added to Competitors: its first scan has started.`);
    void load();
  }

  const lastSearch = data?.terms
    .map((t) => t.lastScanAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .pop();

  return (
    <div className="space-y-4">
      {data && !data.searchReady && (
        <Notice tone="info" title="Keywords need ScrapeCreators">
          Competitors&apos; outliers show here as they are. To follow words and #hashtags on TikTok, Instagram and YouTube, save a ScrapeCreators API key in{' '}
          <Link href="/settings?tab=scrapecreators" className="underline">
            Settings › ScrapeCreators
          </Link>
          .
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          options={[
            { id: 'all' as const, label: 'All' },
            { id: 'channels' as const, label: 'Competitors' },
            { id: 'keywords' as const, label: 'Keywords & hashtags' },
            { id: 'sounds' as const, label: 'Sounds' },
          ]}
          value={view}
          onChange={setView}
        />
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setFilters(!filters)} aria-expanded={filters} aria-label="Filters">
          {[view !== 'sounds' && (only === 'product' ? 'Worth copying' : 'Every video'), days === '2' ? 'last 48 hours' : `last ${days} days`, view !== 'sounds' && `${min}× or more`].filter(Boolean).join(' · ')} {filters ? '▴' : '▾'}
        </Button>
      </div>

      {filters && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {view !== 'sounds' && (
            <Select controlSize="sm" value={only} onChange={(e) => setOnly(e.target.value as typeof only)} className="w-auto" aria-label="Show">
              <option value="product">Worth copying</option>
              <option value="all">Every video</option>
            </Select>
          )}
          <Select controlSize="sm" value={days} onChange={(e) => setDays(e.target.value)} className="w-auto" aria-label="Posted in">
            <option value="2">Last 48 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </Select>
          {view !== 'sounds' && (
            <Select controlSize="sm" value={min} onChange={(e) => setMin(e.target.value)} className="w-auto" aria-label="At least">
              <option value="2">2× median or more</option>
              <option value="3">3× median or more</option>
              <option value="5">5× median or more</option>
              <option value="10">10× median or more</option>
            </Select>
          )}
        </div>
      )}

      {view !== 'channels' && data && (
        <p className="flex min-w-0 items-center gap-2 text-[13.5px] text-ink-3">
          {pending && <Spinner size={12} />}
          <span className="min-w-0 truncate" title={data.terms.map((t) => t.term).join(', ')}>
            {data.terms.length ? `Searching for: ${data.terms.map((t) => t.term).join(', ')}` : 'No keyword followed yet: only competitors’ videos show.'}
          </span>
          <button type="button" className="shrink-0 text-accent hover:underline" onClick={() => setEditing(true)}>
            {data.terms.length ? 'Edit keywords' : 'Add keywords'}
          </button>
        </p>
      )}

      {error && <Notice tone="warn">{error}</Notice>}
      {!data && !error && (
        <p className="flex items-center gap-2 text-secondary text-ink-3">
          <Spinner /> Loading…
        </p>
      )}

      {data && view !== 'sounds' && <ReadyPairs pairs={data.pairs} items={data.items} onOther={setCloning} onHide={(it) => void hide(it)} />}
      {data && view === 'sounds' && <Sounds sounds={data.sounds} onHide={(u) => void hide({ url: u })} onClone={data.selling ? setCloning : undefined} />}
      {data && view !== 'sounds' && (
        <TrendTable
          items={only === 'all' ? data.items : data.worthCopying.flatMap((id) => data.items.filter((it) => it.id === id))}
          only={only}
          view={view}
          days={days}
          min={min}
          onHide={(it) => void hide(it)}
          onWatch={(it) => void watch(it)}
          onOffer={setOffering}
          onClone={data.selling ? setCloning : undefined}
        />
      )}

      {editing && data && (
        <Keywords terms={data.terms} ideas={data.keywords.ideas} stale={data.keywords.stale} ready={data.searchReady} lastSearch={lastSearch} searching={searching} onSearch={() => void searchNow()} onChange={() => void load()} onClose={() => setEditing(false)} />
      )}
      {cloning && <PickBestSeller video={cloning} onClose={() => setCloning(null)} />}

      {offering && <OfferDialog item={offering} onClose={() => setOffering(null)} onDone={() => void load()} />}
    </div>
  );
}

function Keywords({
  terms,
  ideas,
  stale,
  ready,
  lastSearch,
  searching,
  onSearch,
  onChange,
  onClose,
}: {
  terms: TermItem[];
  ideas: KeywordIdea[];
  stale: { id: string; orders: number }[];
  ready: boolean;
  lastSearch?: string;
  searching: boolean;
  onSearch: () => void;
  onChange: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [plats, setPlats] = useState<TrendPlatform[]>([...TREND_PLATFORMS]);
  const [busy, setBusy] = useState(false);

  async function follow(term: string, platforms: readonly TrendPlatform[]) {
    setBusy(true);
    const { ok, j } = await send('/api/trends/terms', 'POST', { term, platforms });
    setBusy(false);
    if (!ok) {
      toast.error(String(j.error ?? 'Could not add it.'));
      return false;
    }
    toast.success(`Following “${j.term}”: its videos show in a few minutes.`);
    onChange();
    return true;
  }
  async function add() {
    if (text.trim() && (await follow(text, plats))) setText('');
  }
  const unsold = new Set(stale.map((s) => s.id));
  async function remove(t: TermItem) {
    const { ok, j } = await send(`/api/trends/terms/${t.id}`, 'DELETE');
    if (!ok) return toast.error(String(j.error ?? 'Could not remove it.'));
    onChange();
  }

  return (
    <Modal
      open
      onClose={onClose}
      width={640}
      title="Keywords & hashtags"
      footer={
        <>
          {lastSearch && <span className="mr-auto text-caption text-ink-3">Last search {ago(lastSearch)}</span>}
          <Button size="sm" variant="secondary" onClick={onSearch} disabled={!ready || !terms.length || searching}>
            {searching ? 'Searching…' : 'Search now'}
          </Button>
          <Button size="sm" variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      {terms.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {terms.map((t) => (
            <li
              key={t.id}
              className={`inline-flex items-center gap-1.5 rounded-full border py-1 pl-3 pr-1 text-[13px] ${t.lastScanError && !t.found ? 'border-warn-line bg-warn-soft text-warn' : 'border-accent-line bg-accent-soft text-accent-hover'}`}
              title={[
                t.platforms.map((p) => TREND_PLATFORM_LABEL[p]).join(', '),
                t.lastScanAt ? `searched ${ago(t.lastScanAt)} · ${t.found} video${t.found === 1 ? '' : 's'} found` : 'searching…',
                unsold.has(t.id) ? 'Little or nothing in your sales matches it: × stops paying for its searches' : '',
                t.lastScanError ?? '',
              ]
                .filter(Boolean)
                .join('\n')}
            >
              {!t.lastScanAt && <Spinner size={12} />}
              {t.term}
              <span className="text-caption opacity-80">{t.lastScanAt ? t.found : ''}</span>
              {unsold.has(t.id) && <span className="rounded-full bg-warn-soft px-1.5 text-caption text-warn">no sales</span>}
              <button type="button" aria-label={`Stop following ${t.term}`} onClick={() => void remove(t)} className="grid size-6 place-items-center rounded-full hover:bg-black/5">
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {ideas.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-ink-3">Selling now:</span>
          {ideas.map((k) => (
            <button
              key={k.term}
              type="button"
              disabled={!ready || busy}
              onClick={() => void follow(k.term, KEYWORD_PLATFORMS)}
              aria-label={`Follow ${k.term}`}
              title={`${k.orders} orders in 7 days. Searches TikTok and Instagram now and once a day: 2 credits each time.`}
              className="rounded-full border border-dashed border-line-strong px-3 py-1 text-[13px] text-ink-2 hover:border-ink-4 hover:text-ink disabled:opacity-50"
            >
              + {k.term} <span className="text-ink-3">{k.orders}</span>
            </button>
          ))}
        </div>
      )}
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label htmlFor="trend-term" className="sr-only">
          Add a keyword or #hashtag
        </label>
        <Input
          id="trend-term"
          controlSize="sm"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a keyword or #hashtag…"
          className="min-w-[200px] flex-1"
          disabled={!ready}
          maxLength={80}
        />
        <div className="flex flex-wrap gap-3" role="group" aria-label="Search on">
          {TREND_PLATFORMS.map((p) => (
            <Checkbox
              key={p}
              label={TREND_PLATFORM_LABEL[p]}
              checked={plats.includes(p)}
              disabled={!ready}
              onChange={(e) => setPlats(e.target.checked ? [...plats, p] : plats.filter((x) => x !== p))}
            />
          ))}
        </div>
        <Button size="sm" variant="accent" type="submit" disabled={!ready || busy || !text.trim() || !plats.length}>
          Follow
        </Button>
      </form>
      <p className="mt-2 text-caption text-ink-3">
        Searched once a day, and on Search now: one ScrapeCreators credit per keyword per platform. Instagram&apos;s search gives no views, so its reels are scored by likes.
      </p>
    </Modal>
  );
}

function Thumb({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="block h-14 w-10 shrink-0 overflow-hidden rounded-md bg-subtle">
      {src && !broken && (
        // Covers are signed links that expire: a broken one is hidden until the next search brings a fresh one.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      )}
    </span>
  );
}

function TrendTable({
  items,
  only,
  view,
  days,
  min,
  onHide,
  onWatch,
  onOffer,
  onClone,
}: {
  items: TrendItem[];
  only: 'all' | 'product';
  view: View;
  days: string;
  min: string;
  onHide: (it: TrendItem) => void;
  onWatch: (it: TrendItem) => void;
  onOffer: (it: TrendItem) => void;
  onClone: OnClone;
}) {
  if (!items.length && only !== 'all')
    return (
      <Empty title="None worth copying">
        Open the filters to see every video or a longer time, or add a keyword of a product that sells.
      </Empty>
    );
  if (!items.length)
    return (
      <Empty title="Nothing rising yet">
        No video of {min}× its median or more posted in the last {days === '2' ? '48 hours' : `${days} days`}
        {view === 'channels' ? ' on the competitors we watch' : view === 'keywords' ? ' in the keywords’ searches' : ''}. Open the filters for a lower median or a longer time, add competitors or follow more keywords.
      </Empty>
    );
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <Table className="min-w-[720px]">
        <thead>
          <tr>
            <Th>Video</Th>
            <Th numeric>Views</Th>
            <Th numeric>vs. median</Th>
            <Th>Posted</Th>
            <Th numeric>Make</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <TrendRow key={`${it.from}:${it.id}`} it={it} onHide={onHide} onWatch={onWatch} onOffer={onOffer} onClone={onClone} />
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function TrendRow({ it, onHide, onWatch, onOffer, onClone }: { it: TrendItem; onHide: (it: TrendItem) => void; onWatch: (it: TrendItem) => void; onOffer: (it: TrendItem) => void; onClone: OnClone }) {
  const likesOnly = it.platform === 'instagram' && it.from === 'term';
  const meta = [it.handle, PLATFORM_NAME[it.platform] ?? it.platform, duration(it.durationS), it.look?.copy ? it.look.format : null].filter(Boolean).join(' · ');
  return (
    <tr className="align-middle hover:bg-subtle">
      <Td className="min-w-[280px] py-2">
        <div className="flex items-center gap-3">
          <Thumb src={it.thumbnailUrl} />
          <div className="min-w-0">
            <a href={it.url} target="_blank" rel="noreferrer" className="line-clamp-1 break-all text-[14px] text-ink hover:underline" title={`${it.title || it.url}\nFound by: ${it.from === 'channel' ? 'competitor ' : ''}${it.sourceLabel}`}>
              {it.title || it.url}
            </a>
            <p className="text-caption text-ink-3">
              {meta}
              {it.soundRising && (
                <span className="text-accent" title={it.soundTitle ?? undefined}>
                  {' '}
                  · ♪ Rising sound
                </span>
              )}
            </p>
            {it.offered.length > 0 && <p className="text-caption text-ink-3">Offered to {it.offered.join(', ')}</p>}
          </div>
        </div>
      </Td>
      <Td numeric className="tabular-nums">
        {likesOnly ? '–' : compact(it.views)}
      </Td>
      <Td numeric>
        <Badge tone="accent" title={likesOnly ? 'By likes: Instagram’s search gives no views' : undefined}>
          {x10(it.score)}
          {likesOnly ? ' ♥' : ''}
        </Badge>
      </Td>
      <Td className="whitespace-nowrap text-[13.5px] text-ink-3">{it.publishedAt ? ago(it.publishedAt) : <span title="The site did not give its date">–</span>}</Td>
      <Td numeric className="whitespace-nowrap">
        <span className="inline-flex items-center gap-1.5">
          {it.cloned ? (
            <Link href={`/social/${it.cloned.projectId}`} className="max-w-[160px] truncate text-[13.5px] text-accent hover:underline" title={it.cloned.name}>
              Cloned · open
            </Link>
          ) : (
            <Button size="sm" variant="accent" {...(onClone ? { onClick: () => onClone(it) } : { href: createHref(it.url) })}>
              Clone
            </Button>
          )}
          <Menu
            label="More"
            align="end"
            trigger={(p) => (
              <IconButton size="sm" variant="ghost" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']}>
                {MORE_ICON}
              </IconButton>
            )}
            items={[
              it.cloned ? { label: 'Clone again', ...(onClone ? { onSelect: () => onClone(it) } : { href: createHref(it.url) }) } : null,
              onClone ? { label: 'Clone with options…', onSelect: () => onClone({ ...it, options: true }) } : null,
              it.from === 'channel' ? { label: `See ${it.handle} in Channels`, href: `/channels/${it.sourceId}` } : null,
              {
                label: 'Offer to a clone schedule…',
                onSelect: () => onOffer(it),
              },
              it.from === 'term' && it.authorUrl && !it.watched
                ? {
                    label: `Watch ${it.handle} as a competitor`,
                    onSelect: () => onWatch(it),
                  }
                : null,
              {
                label: `Open on ${PLATFORM_NAME[it.platform] ?? 'the site'}`,
                onSelect: () => window.open(it.url, '_blank', 'noopener'),
              },
              'divider',
              { label: 'Hide', onSelect: () => onHide(it) },
            ]}
          />
        </span>
      </Td>
    </tr>
  );
}

function Sounds({ sounds, onHide, onClone }: { sounds: SoundItem[]; onHide: (url: string) => void; onClone: OnClone }) {
  if (!sounds.length)
    return (
      <Empty title="No sound used twice yet">
        Sounds come from the videos the keywords find on TikTok and Instagram: one used by two of them or more shows here, and by three or more counts as rising.
      </Empty>
    );
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <Table className="min-w-[760px]">
        <thead>
          <tr>
            <Th>Sound</Th>
            <Th numeric>Videos using it</Th>
            <Th numeric>Their views</Th>
            <Th>Best video</Th>
            <Th numeric>Make</Th>
          </tr>
        </thead>
        <tbody>
          {sounds.map((s) => (
            <tr key={s.soundId} className="align-middle hover:bg-subtle">
              <Td className="min-w-[220px]">
                <p className="text-[14px] text-ink">
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noreferrer" className="hover:underline">
                      ♪ {s.title}
                    </a>
                  ) : (
                    <>♪ {s.title}</>
                  )}
                </p>
                <p className="text-caption text-ink-3">
                  {PLATFORM_NAME[s.platform] ?? s.platform}
                  {s.rising && <span className="text-accent"> · Rising</span>}
                </p>
              </Td>
              <Td numeric className="tabular-nums">
                {s.videos}
              </Td>
              <Td numeric className="tabular-nums">
                {s.platform === 'instagram' ? '–' : compact(s.views)}
              </Td>
              <Td className="max-w-[260px]">
                <a href={s.best.url} target="_blank" rel="noreferrer" className="line-clamp-2 text-[13.5px] text-ink hover:underline">
                  {s.best.title}
                </a>
                <p className="text-caption text-ink-3">
                  {s.best.handle} · {x10(s.best.score)}
                </p>
              </Td>
              <Td numeric className="whitespace-nowrap">
                <span className="inline-flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" {...(onClone ? { onClick: () => onClone(s.best) } : { href: createHref(s.best.url) })}>
                    Clone best
                  </Button>
                  {s.url && (
                    <IconButton size="sm" variant="ghost" label="Hide this sound" onClick={() => onHide(s.url!)}>
                      ×
                    </IconButton>
                  )}
                </span>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function OfferDialog({ item, onClose, onDone }: { item: TrendItem; onClose: () => void; onDone: () => void }) {
  const [list, setList] = useState<{ id: string; name: string }[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch('/api/schedules', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const clones = ((j?.schedules ?? []) as { id: string; name: string; kind: string }[]).filter((s) => s.kind === 'clone_outliers');
        setList(clones);
        setPick(clones[0]?.id ?? '');
      })
      .catch(() => setList([]));
  }, []);
  async function offer() {
    setBusy(true);
    const { ok, j } = await send('/api/trends/offer', 'POST', {
      scheduleId: pick,
      from: item.from,
      id: item.id,
    });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not offer it.'));
    toast.success(`Offered to “${j.scheduleName}”: pick its product at the top of Schedules.`);
    onDone();
    onClose();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Offer to a clone schedule"
      description="It waits at the top of Schedules with that schedule's products: pick one and press Clone. Nothing is made before."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accent" onClick={() => void offer()} disabled={!pick || busy}>
            Offer
          </Button>
        </>
      }
    >
      <p className="mb-3 line-clamp-2 text-[13.5px] text-ink-2">{item.title || item.url}</p>
      {list === null ? (
        <Spinner />
      ) : list.length ? (
        <Select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Clone schedule">
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      ) : (
        <p className="text-secondary text-ink-3">
          No Clone new outliers schedule yet: add one on{' '}
          <Link href="/schedules" className="underline">
            Schedules
          </Link>
          .
        </p>
      )}
    </Modal>
  );
}
