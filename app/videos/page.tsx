import { and, count, desc, eq, gte, ilike, isNull, lt, or, sql } from 'drizzle-orm';
import { db, describeDbError } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { socialProjects } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { listVideos, PAGE_SIZE, RESTING, type Kind, type Range, type Sort, type StatusGroup } from '@/lib/library/videos';
import { makerNames, mayChange } from '@/lib/library/creator';
import { templateBlockers } from '@/lib/social/templateCheck';
import { listFolders, type FolderRow } from '@/lib/library/folders';
import { visibleProjectSql, viewerOf } from '@/lib/channels/access';
import { chipsForRuns, ownChannelChoices } from '@/lib/channels/targets';
import { cardDate } from '@/lib/channels/format';
import { dayRange, POSTING_FILTERS, readDay, type PostingFilter, type TargetChip } from '@/lib/channels/rules';
import { DraftsList } from '@/components/videos/DraftsList';
import { VideosGrid, type VideoCard } from '@/components/videos/VideosGrid';
import { VideosFilters } from '@/components/videos/VideosFilters';
import { AutoRefresh } from '@/components/videos/AutoRefresh';
import { Button, Empty, Notice, PageHeader, PageShell, PageTabs } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Every video made, whatever its kind: the one list behind the one creator
 * (/create). Searched, filtered, sorted and paged in the database, so every
 * video is reachable and the counts are real. Projects still being prepared
 * (no run yet) are listed first, to pick up where they stopped. The page
 * refreshes itself while something on it is being made.
 */

const KINDS: { id: 'all' | Kind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'social', label: 'Social' },
  { id: 'ugc', label: 'UGC' },
  { id: 'vsl', label: 'VSL' },
  { id: 'edit', label: 'Edit video' },
];

const STATUS: Record<string, { label: string; tone: VideoCard['statusTone'] }> = {
  ready: { label: 'Ready', tone: 'success' },
  awaiting_frame_review: { label: 'Review frames', tone: 'warn' },
  awaiting_prompt_review: { label: 'Review prompts', tone: 'warn' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Stopped', tone: 'neutral' },
};
const WORKING = { label: 'Working', tone: 'accent' as const };

type Params = {
  kind?: string;
  q?: string;
  status?: string;
  range?: string;
  sort?: string;
  page?: string;
  mine?: string;
  folder?: string;
  /** range=custom: YYYY-MM-DD */
  from?: string;
  to?: string;
  /** One of our channels (id) or "none"; mych=1: the channels I manage; posting: planned / published / skipped. */
  channel?: string;
  mych?: string;
  posting?: string;
};

const pick = <T extends string>(v: string | undefined, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);

export default async function VideosPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const kind = pick(sp.kind, ['all', 'social', 'ugc', 'vsl', 'edit'] as const, 'all');
  const status = pick(sp.status, ['all', 'ready', 'review', 'working', 'failed'] as const, 'all') as StatusGroup | 'all';
  const range = pick(sp.range, ['all', 'today', 'week', 'month', 'custom'] as const, 'all') as Range;
  const from = range === 'custom' ? readDay(sp.from) : null;
  const to = range === 'custom' ? readDay(sp.to) : null;
  const channel = sp.channel === 'none' || /^[0-9a-f-]{36}$/i.test(sp.channel ?? '') ? sp.channel! : null;
  const posting = pick(sp.posting, POSTING_FILTERS, 'all') as PostingFilter;
  const sort = pick(sp.sort, ['newest', 'oldest', 'name'] as const, 'newest') as Sort;
  const q = (sp.q ?? '').slice(0, 100);
  const pageNo = Math.max(1, Number(sp.page) || 1);

  const user = await currentUser();
  const mine = sp.mine === '1' && user ? user.id : null;
  // Who is looking: a member sees theirs and the videos tagged to the channels they manage.
  const viewer = viewerOf(user);
  const myChannels = sp.mych === '1' && user ? user.id : null;
  // A channel filter narrows the made videos; drafts (tagged on their project) are left out then.
  const byChannel = Boolean(channel || myChannels || posting !== 'all');
  // A folder (from /folders): its id, or "none" for the videos in no folder.
  const folder = sp.folder === 'none' || /^[0-9a-f-]{36}$/i.test(sp.folder ?? '') ? sp.folder! : null;
  let folderList: FolderRow[] = [];

  let data: Awaited<ReturnType<typeof listVideos>> | null = null;
  let drafts: { id: string; name: string; status: string; adKind: Kind; createdAt: Date; productName: string; createdBy: string | null }[] = [];
  // Drafts per kind (listed above the videos), so a tab with only drafts does not read 0.
  const draftCounts: Record<string, number> = {};
  let names = new Map<string, string>();
  let blocked = new Map<string, string | null>();
  // The channels each video is meant for, with its posting state (video_targets), and our channels for the pickers.
  let chips = new Map<string, TargetChip[]>();
  let channelList: Awaited<ReturnType<typeof ownChannelChoices>> = [];
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) {
      data = await listVideos({ brandId: brand.id, kind, q, status, range, from, to, sort, page: pageNo, mine, folder, viewer, channel, myChannels, posting });
      folderList = await listFolders(brand.id, viewer);
      channelList = await ownChannelChoices(brand.id, viewer);
      // Drafts under the same time filter as the videos (when they were started).
      const span = range === 'custom' ? dayRange(from, to) : null;
      const draftWhen =
        range === 'custom'
          ? and(span?.start ? gte(socialProjects.createdAt, span.start) : undefined, span?.end ? lt(socialProjects.createdAt, span.end) : undefined)
          : range !== 'all'
            ? sql`${socialProjects.createdAt} > now() - make_interval(days => ${range === 'today' ? 1 : range === 'week' ? 7 : 31})`
            : undefined;
      // Drafts only on the first page of the plain view (they are not videos yet, nor in folders); Edit video has none.
      if (pageNo === 1 && !folder && !byChannel && kind !== 'edit' && (status === 'all' || status === 'working')) {
        const like = q ? `%${q}%` : null;
        drafts = await db
          .select({
            id: socialProjects.id,
            name: socialProjects.name,
            status: socialProjects.status,
            adKind: socialProjects.adKind,
            createdAt: socialProjects.createdAt,
            productName: socialProjects.productName,
            createdBy: socialProjects.createdBy,
          })
          .from(socialProjects)
          .where(
            and(
              eq(socialProjects.brandId, brand.id),
              isNull(socialProjects.runId),
              kind === 'all' ? undefined : eq(socialProjects.adKind, kind),
              like ? or(ilike(socialProjects.name, like), ilike(socialProjects.productName, like)) : undefined,
              mine ? eq(socialProjects.createdBy, mine) : undefined,
              draftWhen,
              visibleProjectSql(viewer, 'social_projects'),
            ),
          )
          .orderBy(desc(socialProjects.createdAt))
          .limit(30);
      }
      if (!folder && !byChannel && (status === 'all' || status === 'working')) {
        const like = q ? `%${q}%` : null;
        const perKind = await db
          .select({ kind: socialProjects.adKind, n: count() })
          .from(socialProjects)
          .where(
            and(
              eq(socialProjects.brandId, brand.id),
              isNull(socialProjects.runId),
              like ? or(ilike(socialProjects.name, like), ilike(socialProjects.productName, like)) : undefined,
              mine ? eq(socialProjects.createdBy, mine) : undefined,
              draftWhen,
              visibleProjectSql(viewer, 'social_projects'),
            ),
          )
          .groupBy(socialProjects.adKind);
        for (const r of perKind) {
          draftCounts[r.kind] = (draftCounts[r.kind] ?? 0) + Number(r.n);
          draftCounts.all = (draftCounts.all ?? 0) + Number(r.n);
        }
      }
      chips = await chipsForRuns(brand.id, data.rows.map((r) => r.id));
      names = await makerNames([...data.rows.map((r) => r.createdBy), ...drafts.map((d) => d.createdBy)]);
      // "Save as template" is offered only where the save would not be refused.
      blocked = await templateBlockers(
        data.rows.filter((r) => r.projectId && r.status === 'ready').map((r) => r.projectId!),
        brand.id,
      );
    }
  } catch (err) {
    dbError = describeDbError(err);
  }

  const query = (patch: Partial<Params>) => {
    const next = new URLSearchParams();
    const all = {
      kind,
      q,
      status,
      range,
      from: from ?? undefined,
      to: to ?? undefined,
      sort,
      page: String(pageNo),
      mine: sp.mine,
      folder: folder ?? undefined,
      channel: channel ?? undefined,
      mych: sp.mych,
      posting,
      ...patch,
    };
    for (const [k, v] of Object.entries(all)) {
      if (
        !v ||
        (k === 'kind' && v === 'all') ||
        (k === 'status' && v === 'all') ||
        (k === 'range' && v === 'all') ||
        (k === 'posting' && v === 'all') ||
        ((k === 'from' || k === 'to') && (patch.range ?? range) !== 'custom') ||
        (k === 'sort' && v === 'newest') ||
        (k === 'page' && v === '1')
      )
        continue;
      next.set(k, String(v));
    }
    const s = next.toString();
    return s ? `/videos?${s}` : '/videos';
  };

  const rows = data?.rows ?? [];
  const filtered = Boolean(q || status !== 'all' || range !== 'all' || mine || byChannel);
  const working = rows.some((r) => !RESTING.has(r.status)) || drafts.some((d) => d.status !== 'ready' && d.status !== 'failed');

  const cards: VideoCard[] = rows.map((r) => {
    const st = STATUS[r.status] ?? WORKING;
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      statusLabel: st.label,
      statusTone: st.tone,
      ready: r.status === 'ready',
      resting: RESTING.has(r.status),
      date: cardDate(r.createdAt),
      seconds: r.audioSeconds,
      frame: r.frame,
      exportUrl: r.exportUrl,
      outdated: r.outdated,
      projectId: r.projectId,
      productName: r.productName,
      templateId: r.templateId,
      editId: r.editId,
      templateBlocked: r.projectId ? (blocked.get(r.projectId) ?? null) : null,
      saving: r.saving,
      shared: Boolean(r.shareToken),
      shareToken: r.shareToken,
      review: r.review,
      reviewOld: Boolean(r.review && r.exportedAt && new Date(r.review.at) < r.exportedAt),
      maker: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
      canChange: mayChange(user, r.createdBy),
      folderId: r.folderId,
      chips: chips.get(r.id) ?? [],
    };
  });
  const inFolder = folder === 'none' ? { name: 'Not in a folder' } : folder ? folderList.find((f) => f.id === folder) : null;

  return (
    <PageShell width="wide">
      <AutoRefresh active={working} />
      <PageHeader
        eyebrow={inFolder ? 'Library · Folders' : 'Library'}
        title={inFolder ? inFolder.name : 'Videos'}
        back={inFolder ? { href: '/folders', label: 'All folders' } : undefined}
        description={
          folder === 'none'
            ? 'The videos not filed in any folder. File one from its ⋯ menu, or tick several and use Move to folder.'
            : inFolder
            ? 'The videos filed in this folder. Move a video in or out from its ⋯ menu, or tick several and use Move to folder.'
            : 'Every video ad you have made — search, filter, download, share for review, or make one again for another product.'
        }
        actions={
          <Button href="/create" variant="primary">
            ✦ New video ad
          </Button>
        }
      />

      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}

      <PageTabs
        className="mb-4"
        value={kind}
        tabs={KINDS.map((t) => ({ id: t.id, label: t.label, count: (data?.counts[t.id] ?? 0) + (draftCounts[t.id] ?? 0), href: query({ kind: t.id, page: '1' }) }))}
      />
      <VideosFilters
        q={q}
        status={status}
        range={range}
        from={from}
        to={to}
        sort={sort}
        mine={Boolean(mine)}
        channel={channel}
        myChannels={Boolean(myChannels)}
        posting={posting}
        channels={channelList.map((c) => ({ id: c.id, platform: c.platform, handle: c.handle, name: c.name, managed: c.managed }))}
      />

      {drafts.length > 0 && (
        <DraftsList
          drafts={drafts.map((d) => ({
            id: d.id,
            name: d.name,
            status: d.status,
            kind: d.adKind,
            productName: d.productName,
            date: cardDate(d.createdAt),
            maker: d.createdBy ? (names.get(d.createdBy) ?? null) : null,
            canChange: mayChange(user, d.createdBy),
          }))}
        />
      )}

      {cards.length === 0 ? (
        <Empty
          title={filtered ? 'No video matches' : folder ? 'This folder is empty' : 'No videos here yet'}
          action={
            filtered ? (
              <Button href={query({ q: '', status: 'all', range: 'all', mine: undefined, channel: undefined, mych: undefined, posting: 'all', page: '1' })}>Clear the filters</Button>
            ) : folder ? (
              <Button href="/videos">Go to all videos</Button>
            ) : (
              <Button href="/create" variant="primary">
                Make your first video
              </Button>
            )
          }
        >
          {filtered
            ? 'Try another word, or clear the filters.'
            : folder
              ? 'No video is filed here yet. On Videos, open a video’s ⋯ menu (or tick several) and choose Move to folder.'
              : 'Start from a proven reference video — the creator walks you through it.'}
        </Empty>
      ) : (
        <VideosGrid
          items={cards}
          folders={folderList.map((f) => ({ id: f.id, name: f.name }))}
          channels={channelList.map((c) => ({ id: c.id, platform: c.platform, handle: c.handle, name: c.name, managed: c.managed }))}
        />
      )}

      {data && data.pages > 1 && (
        <nav className="mt-8 flex flex-wrap items-center justify-between gap-3" aria-label="Pages">
          <p className="text-[13.5px] text-ink-3">
            {(data.page - 1) * PAGE_SIZE + 1}–{Math.min(data.page * PAGE_SIZE, data.total)} of {data.total}
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" href={query({ page: String(data.page - 1) })} className={data.page <= 1 ? 'pointer-events-none opacity-40' : ''}>
              ← Previous
            </Button>
            {pagesAround(data.page, data.pages).map((p, i) =>
              p === '…' ? (
                <span key={`gap${i}`} className="px-2 text-ink-4">
                  …
                </span>
              ) : (
                <Button key={p} size="sm" variant={p === data!.page ? 'primary' : 'ghost'} href={query({ page: String(p) })}>
                  {p}
                </Button>
              ),
            )}
            <Button size="sm" href={query({ page: String(data.page + 1) })} className={data.page >= data.pages ? 'pointer-events-none opacity-40' : ''}>
              Next →
            </Button>
          </div>
        </nav>
      )}
    </PageShell>
  );
}

/** 1 … 4 5 [6] 7 8 … 20 */
function pagesAround(at: number, total: number): (number | '…')[] {
  const set = new Set([1, total, at - 1, at, at + 1, at - 2, at + 2].filter((p) => p >= 1 && p <= total));
  const list = [...set].sort((a, b) => a - b);
  const out: (number | '…')[] = [];
  list.forEach((p, i) => {
    if (i && p - list[i - 1] > 1) out.push('…');
    out.push(p);
  });
  return out;
}
