import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db';
import { visibleRunSql } from '../channels/access';
import { dayRange, type PostingFilter, type Viewer } from '../channels/rules';

/**
 * The video library's query: one page of runs with search, filters and real
 * counts — done in the database, so hundreds of videos are all reachable.
 *
 * A run's kind is its Social project's (social / ugc / vsl), else "edit" for
 * an Edit video upload, "social" for an old Social run and "vsl" for a
 * script-wizard run. Status groups the
 * run states as the cards show them.
 */

export type Kind = 'social' | 'ugc' | 'vsl' | 'edit';
export type StatusGroup = 'ready' | 'review' | 'working' | 'failed';
export type Range = 'today' | 'week' | 'month' | 'all' | 'custom';
export type Sort = 'newest' | 'oldest' | 'name';

export const PAGE_SIZE = 24;

export interface VideoQuery {
  brandId: string;
  kind?: Kind | 'all';
  q?: string;
  status?: StatusGroup | 'all';
  range?: Range;
  sort?: Sort;
  page?: number;
  /** Only this user's videos. */
  mine?: string | null;
  /** Only the videos filed in this folder (folders.id), or 'none' for those in no folder. */
  folder?: string | null;
  /** range 'custom': local days YYYY-MM-DD, either may be open. */
  from?: string | null;
  to?: string | null;
  /** Who is looking: a member sees theirs and the videos tagged to the channels they manage (lib/channels/access.ts). */
  viewer?: Viewer;
  /** Only the videos tagged to this one of our channels (channels.id), or 'none' for those tagged to none. */
  channel?: string | null;
  /** Only the videos tagged to a channel this user manages (app_users.id). */
  myChannels?: string | null;
  /** Only the videos with a tag in this posting state (on the channel filter's channel, when one is picked). */
  posting?: PostingFilter;
}

export interface VideoRow {
  id: string;
  name: string;
  status: string;
  createdAt: Date;
  audioSeconds: number | null;
  createdBy: string | null;
  shareToken: string | null;
  review: { status: 'approved' | 'changes'; comment: string; by: string; at: string } | null;
  kind: Kind;
  projectId: string | null;
  productName: string | null;
  exportUrl: string | null;
  exportedAt: Date | null;
  /** The export no longer shows the video as it is (edited since). */
  outdated: boolean;
  frame: string | null;
  templateId: string | null;
  /** The Edit video project of an upload (kind "edit"): it opens on /edit-video/<editId>. */
  editId: string | null;
  /** A template save of this video running now (it takes minutes). */
  saving: boolean;
  /** The library folder it is filed in (folders.id); null = none. */
  folderId: string | null;
}

const KIND = sql`coalesce((select sp.ad_kind from social_projects sp where sp.run_id = r.id order by sp.created_at desc limit 1), case r.voice_id when 'social' then 'social' when 'upload' then 'edit' else 'vsl' end)`;
const STATUS_GROUP = sql`case
  when r.status = 'ready' then 'ready'
  when r.status in ('awaiting_frame_review','awaiting_prompt_review') then 'review'
  when r.status in ('failed','cancelled') then 'failed'
  else 'working' end`;

function where(q: VideoQuery, withKind: boolean): SQL {
  const parts: SQL[] = [sql`r.brand_id = ${q.brandId}`];
  if (withKind && q.kind && q.kind !== 'all') parts.push(sql`${KIND} = ${q.kind}`);
  if (q.status && q.status !== 'all') parts.push(sql`${STATUS_GROUP} = ${q.status}`);
  if (q.mine) parts.push(sql`r.created_by = ${q.mine}`);
  if (q.folder === 'none') parts.push(sql`r.folder_id is null`);
  else if (q.folder) parts.push(sql`r.folder_id = ${q.folder}`);
  const term = q.q?.trim();
  if (term) {
    const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    parts.push(sql`(r.name ilike ${like} or exists (select 1 from social_projects sp where sp.run_id = r.id and sp.product_name ilike ${like}))`);
  }
  if (q.range === 'custom') {
    const { start, end } = dayRange(q.from ?? null, q.to ?? null);
    if (start) parts.push(sql`r.created_at >= ${start.toISOString()}`);
    if (end) parts.push(sql`r.created_at < ${end.toISOString()}`);
  } else if (q.range && q.range !== 'all') {
    const days = q.range === 'today' ? 1 : q.range === 'week' ? 7 : 31;
    parts.push(sql`r.created_at > now() - make_interval(days => ${days})`);
  }
  if (q.viewer !== undefined) parts.push(visibleRunSql(q.viewer));
  // The channel filters: one tag row must match them all (that channel, one I manage, that state).
  if (q.channel === 'none') parts.push(sql`not exists (select 1 from video_targets t where t.run_id = r.id)`);
  else {
    const t: SQL[] = [];
    if (q.channel) t.push(sql`t.channel_id = ${q.channel}`);
    if (q.myChannels) t.push(sql`t.channel_id in (select m.channel_id from channel_managers m where m.user_id = ${q.myChannels})`);
    if (q.posting && q.posting !== 'all') t.push(sql`t.status = ${q.posting}`);
    if (t.length) parts.push(sql`exists (select 1 from video_targets t where t.run_id = r.id and ${sql.join(t, sql` and `)})`);
  }
  return sql.join(parts, sql` and `);
}

type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);

export async function listVideos(
  q: VideoQuery,
): Promise<{ rows: VideoRow[]; total: number; counts: Record<'all' | Kind, number>; page: number; pages: number }> {
  const page = Math.max(1, Math.floor(q.page ?? 1));
  const order = q.sort === 'oldest' ? sql`r.created_at asc` : q.sort === 'name' ? sql`lower(r.name) asc, r.created_at desc` : sql`r.created_at desc`;

  // Counts per kind under the other filters (the kind tabs); the total under all of them.
  const countRows = rowsOf(await db.execute(sql`select ${KIND} as kind, count(*)::int as n from runs r where ${where(q, false)} group by 1`));
  const counts: Record<'all' | Kind, number> = { all: 0, social: 0, ugc: 0, vsl: 0, edit: 0 };
  for (const c of countRows) {
    const k = String(c.kind) as Kind;
    if (k in counts) counts[k] += Number(c.n);
    counts.all += Number(c.n);
  }
  const total = q.kind && q.kind !== 'all' ? counts[q.kind] : counts.all;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(page, pages);
  const rows = await selectRows(where(q, true), order, PAGE_SIZE, (at - 1) * PAGE_SIZE);
  return { rows, total, counts, page: at, pages };
}

/** Videos by id, with the same fields and outdated rule as the list; a viewer given sees only what the library would show them. */
export async function getVideos(brandId: string, ids: string[], viewer?: Viewer): Promise<VideoRow[]> {
  const list = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!list.length) return [];
  const inList = sql.join(
    list.map((x) => sql`${x}`),
    sql`, `,
  );
  const seen = viewer !== undefined ? visibleRunSql(viewer) : sql`true`;
  return selectRows(sql`r.brand_id = ${brandId} and r.id in (${inList}) and ${seen}`, sql`r.created_at desc`, list.length, 0);
}

export async function getVideo(brandId: string, id: string, viewer?: Viewer): Promise<VideoRow | null> {
  return (await getVideos(brandId, [id], viewer))[0] ?? null;
}

async function selectRows(filter: SQL, order: SQL, limit: number, offset: number): Promise<VideoRow[]> {
  const raw = rowsOf(
    await db.execute(sql`
      select r.id, r.name, r.status, r.created_at, r.audio_seconds, r.created_by, r.share_token, r.review, r.folder_id,
        ${KIND} as kind,
        sp.id as project_id, sp.product_name,
        p.export_url, p.exported_at,
        (p.export_url is null or p.exported_at is null
          or p.updated_at > p.exported_at
          or coalesce(p.export_speed, 1) <> p.speed
          or exists (select 1 from segments s where s.run_id = r.id and s.updated_at > p.exported_at)) as outdated,
        (select s.frame_url from segments s where s.run_id = r.id and s.index = 0 limit 1) as frame,
        (select t.id from social_templates t where t.source_run_id = r.id order by t.created_at desc limit 1) as template_id,
        (select ep.id from edit_projects ep where ep.run_id = r.id limit 1) as edit_id,
        exists (select 1 from template_saves ts where ts.project_id = sp.id and ts.status = 'working' and ts.updated_at > now() - interval '25 minutes') as saving
      from runs r
      left join lateral (select id, product_name from social_projects sp where sp.run_id = r.id order by sp.created_at desc limit 1) sp on true
      left join lateral (select export_url, exported_at, updated_at, export_speed, speed from projects p where p.run_id = r.id limit 1) p on true
      where ${filter}
      order by ${order}
      limit ${limit} offset ${offset}`),
  );
  return raw.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    status: String(r.status),
    createdAt: new Date(String(r.created_at)),
    audioSeconds: r.audio_seconds == null ? null : Number(r.audio_seconds),
    createdBy: (r.created_by as string | null) ?? null,
    shareToken: (r.share_token as string | null) ?? null,
    review: (r.review as VideoRow['review']) ?? null,
    kind: String(r.kind) as Kind,
    projectId: (r.project_id as string | null) ?? null,
    productName: (r.product_name as string | null) ?? null,
    exportUrl: (r.export_url as string | null) ?? null,
    exportedAt: r.exported_at ? new Date(String(r.exported_at)) : null,
    outdated: Boolean(r.outdated),
    frame: (r.frame as string | null) ?? null,
    templateId: (r.template_id as string | null) ?? null,
    editId: (r.edit_id as string | null) ?? null,
    saving: Boolean(r.saving),
    folderId: (r.folder_id as string | null) ?? null,
  }));
}

/** States in which a run is not being worked on (the list refreshes itself while any is not). */
export const RESTING = new Set(['ready', 'failed', 'cancelled', 'awaiting_frame_review', 'awaiting_prompt_review']);
