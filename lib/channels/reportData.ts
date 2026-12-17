import { sql } from 'drizzle-orm';
import { db } from '../db';
import type { Viewer } from './rules';
import type { Platform } from './platform';
import { calendarChannels } from './targets';
import { videoIdFromUrl } from './platform';
import { videoModelLabel } from '../domain/modelLabel';
import { adKindOf, groupPosts, medianOf, weeklyGains, weeksOf, type GroupRow, type ReportRange } from './report';

/**
 * /channels/report and GET /api/channels/report: how our channels did over the
 * last 7, 30 or 90 days. Views gained come from the stats rows (one per video
 * per day, written by each scan), so a channel scanned rarely shows its gains
 * in the week of the scan. A member sees the channels they manage.
 */

type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);
const num = (v: unknown): number | null => (v == null ? null : Number(v));

export interface ChannelReport {
  id: string;
  platform: Platform;
  handle: string;
  name: string | null;
  colour: number;
  /** Views gained by week (Monday "YYYY-MM-DD"), oldest first. */
  weeks: { week: string; views: number }[];
  gained: number;
  /** Posts that came out in the range, and their median views now. */
  posts: number;
  medianViews: number | null;
}

export interface TopPost {
  id: string;
  url: string;
  title: string;
  publishedAt: string | null;
  views: number | null;
  score: number | null;
  channel: { id: string; platform: Platform; handle: string; name: string | null };
  run: { id: string; name: string } | null;
}

export interface Report {
  days: ReportRange;
  from: string;
  to: string;
  weeks: string[];
  channels: ChannelReport[];
  top: TopPost[];
  /** Posts linked to app videos, by what they were made as. */
  linked: number;
  byKind: GroupRow[];
  byTemplate: GroupRow[];
  byProduct: GroupRow[];
  /** Who made the app video (its run's creator). */
  byMaker: GroupRow[];
  /** The video model that made its clips. */
  byVideoModel: GroupRow[];
  /** Our posts made from another channel's video (a project made from its link): ours against the original. */
  remakes: Remake[];
}

export interface Remake {
  ours: { url: string; title: string; views: number | null; score: number | null; channel: TopPost['channel']; run: { id: string; name: string } };
  original: { url: string; title: string; views: number | null; score: number | null; channel: { id: string; platform: Platform; handle: string; name: string | null; kind: string } };
}

export async function channelReport(brandId: string, viewer: Viewer, days: ReportRange, now = new Date()): Promise<Report> {
  const to = now;
  const from = new Date(now.getTime() - days * 86_400_000);
  const chans = await calendarChannels(brandId, viewer);
  const ids = chans.map((c) => c.id);
  const weeks = weeksOf(from, to);
  const empty: Report = { days, from: from.toISOString(), to: to.toISOString(), weeks, channels: [], top: [], linked: 0, byKind: [], byTemplate: [], byProduct: [], byMaker: [], byVideoModel: [], remakes: [] };
  if (!ids.length) return empty;
  const idList = sql.join(
    ids.map((x) => sql`${x}::uuid`),
    sql`, `,
  );

  // Every video of these channels with its stats in the range, and the last row before it (where counting starts).
  const videos = rowsOf(
    await db.execute(sql`
      select v.id, v.channel_id, coalesce(v.published_at, v.first_seen_at) as since
      from channel_videos v where v.channel_id in (${idList})`),
  );
  const stats = rowsOf(
    await db.execute(sql`
      select s.video_id, s.at, s.views from channel_video_stats s join channel_videos v on v.id = s.video_id
      where v.channel_id in (${idList}) and s.at >= ${from.toISOString()}
      union all
      select * from (
        select distinct on (s.video_id) s.video_id, s.at, s.views from channel_video_stats s join channel_videos v on v.id = s.video_id
        where v.channel_id in (${idList}) and s.at < ${from.toISOString()}
        order by s.video_id, s.at desc) prev`),
  );
  const statsBy = new Map<string, { at: Date; views: number | null }[]>();
  for (const s of stats) {
    const k = String(s.video_id);
    statsBy.set(k, [...(statsBy.get(k) ?? []), { at: new Date(String(s.at)), views: num(s.views) }]);
  }

  // Posts that came out in the range (with what they were made as, when linked).
  const posts = rowsOf(
    await db.execute(sql`
      select v.id, v.channel_id, v.url, v.title, v.views, v.score, coalesce(v.published_at, v.first_seen_at) as at, v.published_at,
        v.outlier, r.id as run_id, r.name as run_name, r.voice_id, r.video_model, r.video_provider, u.username as maker,
        p.ad_kind, p.product_name, p.source_url, t.name as template_name
      from channel_videos v
      left join runs r on r.id = v.run_id
      left join app_users u on u.id = r.created_by
      left join lateral (select sp.ad_kind, sp.product_name, sp.template_id, sp.source_url from social_projects sp where sp.run_id = r.id order by sp.created_at desc limit 1) p on true
      left join social_templates t on t.id = p.template_id
      where v.channel_id in (${idList}) and coalesce(v.published_at, v.first_seen_at) >= ${from.toISOString()} and coalesce(v.published_at, v.first_seen_at) < ${to.toISOString()}`),
  );

  const channels: ChannelReport[] = chans.map((c) => {
    const vids = videos.filter((v) => String(v.channel_id) === c.id);
    const gains = weeklyGains(
      vids.map((v) => ({ since: v.since ? new Date(String(v.since)) : null, stats: statsBy.get(String(v.id)) ?? [] })),
      from,
      to,
    );
    const mine = posts.filter((p) => String(p.channel_id) === c.id);
    const w = weeks.map((week) => ({ week, views: gains.get(week) ?? 0 }));
    return {
      id: c.id,
      platform: c.platform,
      handle: c.handle,
      name: c.name,
      colour: c.colour,
      weeks: w,
      gained: w.reduce((s, x) => s + x.views, 0),
      posts: mine.length,
      medianViews: medianOf(mine.map((p) => num(p.views))),
    };
  });

  const chOf = (id: string) => chans.find((c) => c.id === id)!;
  const top: TopPost[] = [...posts]
    .sort((a, b) => (num(b.views) ?? -1) - (num(a.views) ?? -1))
    .slice(0, 10)
    .map((p) => {
      const c = chOf(String(p.channel_id));
      return {
        id: String(p.id),
        url: String(p.url),
        title: String(p.title ?? ''),
        publishedAt: p.published_at ? new Date(String(p.published_at)).toISOString() : null,
        views: num(p.views),
        score: num(p.score),
        channel: { id: c.id, platform: c.platform, handle: c.handle, name: c.name },
        run: p.run_id ? { id: String(p.run_id), name: String(p.run_name ?? 'Video') } : null,
      };
    });

  const linked = posts.filter((p) => p.run_id);
  const g = (key: (p: Raw) => string) => groupPosts(linked.map((p) => ({ key: key(p), views: num(p.views), score: num(p.score), outlier: p.outlier === true })));

  // Remakes: a linked post whose project was made from a video link we also track (a competitor's, usually).
  const sources = linked
    .map((p) => ({ p, src: p.source_url ? videoIdFromUrl(String(p.source_url)) : null }))
    .filter((x): x is { p: Raw; src: { platform: Platform; id: string } } => Boolean(x.src?.id));
  const originals = sources.length
    ? rowsOf(
        await db.execute(sql`
          select v.platform_id, c.platform, v.url, v.title, v.views, v.score, c.id as channel_id, c.handle, c.name, c.kind
          from channel_videos v join channels c on c.id = v.channel_id
          where c.brand_id = ${brandId} and v.platform_id in (${sql.join(
            sources.map((x) => sql`${x.src.id}`),
            sql`, `,
          )})`),
      )
    : [];
  const remakes: Remake[] = [];
  for (const { p, src } of sources) {
    const o = originals.find((r) => String(r.platform_id) === src.id && r.platform === src.platform && String(r.channel_id) !== String(p.channel_id));
    if (!o) continue;
    const c = chOf(String(p.channel_id));
    remakes.push({
      ours: { url: String(p.url), title: String(p.title ?? ''), views: num(p.views), score: num(p.score), channel: { id: c.id, platform: c.platform, handle: c.handle, name: c.name }, run: { id: String(p.run_id), name: String(p.run_name ?? 'Video') } },
      original: { url: String(o.url), title: String(o.title ?? ''), views: num(o.views), score: num(o.score), channel: { id: String(o.channel_id), platform: o.platform as Platform, handle: String(o.handle), name: o.name ? String(o.name) : null, kind: String(o.kind) } },
    });
  }
  return {
    ...empty,
    channels,
    top,
    linked: linked.length,
    byKind: g((p) => adKindOf((p.ad_kind as string | null) ?? null, (p.voice_id as string | null) ?? null)),
    byTemplate: g((p) => (p.template_name ? String(p.template_name) : 'No template')),
    byProduct: g((p) => (p.product_name ? String(p.product_name) : 'No product named')),
    byMaker: g((p) => (p.maker ? String(p.maker) : 'Unknown')),
    byVideoModel: g((p) => videoModelLabel({ videoModel: (p.video_model as string | null) ?? null, videoProvider: (p.video_provider as string | null) ?? null }) ?? 'Default'),
    remakes,
  };
}
