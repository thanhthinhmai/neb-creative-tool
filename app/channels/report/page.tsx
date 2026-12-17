import Link from 'next/link';
import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { channelName, compact, shortDate } from '@/lib/channels/format';
import { PLATFORM_LABEL } from '@/lib/channels/platform';
import { readRange, REPORT_RANGES, type GroupRow } from '@/lib/channels/report';
import { channelReport, type ChannelReport, type Report } from '@/lib/channels/reportData';
import { channelColour } from '@/lib/channels/calendar';
import { Card, Empty, Notice, PageHeader, PageShell, PageTabs, Table, Td, Th } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** A ×median score: "×1.4", "–" when unknown. */
const times = (x: number | null) => (x == null ? '–' : `×${x >= 10 ? Math.round(x) : x.toFixed(1)}`);

const weekLabel = (k: string) => new Date(`${k}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/**
 * How our channels did over the last 7, 30 or 90 days: views gained per week,
 * posts and their median views, the top posts, and the posts made in the app
 * by ad kind, template and product. A member sees the channels they manage.
 */
export default async function ChannelReportPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const days = readRange((await searchParams).days);
  let report: Report | null = null;
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) report = await channelReport(brand.id, viewerOf(await currentUser()), days);
  } catch (err) {
    dbError = describeDbError(err);
  }
  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Channels"
        title="Performance report"
        back={{ href: '/channels', label: 'Channels' }}
        description="Our channels over a period: views gained each week, what came out and how it did, and which kinds of app videos do best. Numbers come from the daily scans."
      />
      <PageTabs
        className="mb-5"
        value={String(days)}
        tabs={REPORT_RANGES.map((d) => ({ id: String(d), label: `Last ${d} days`, href: `/channels/report?days=${d}` }))}
      />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      {report && !report.channels.length ? (
        <Empty title="No channels of ours to report on">
          Add our channels on <Link href="/channels" className="text-accent hover:underline">Channels</Link> (a member sees the ones they manage).
        </Empty>
      ) : report ? (
        <div className="space-y-6">
          <section>
            <h2 className="mb-2 text-subsection text-ink">Views gained by week</h2>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {report.channels.map((c) => (
                <ChannelCard key={c.id} c={c} />
              ))}
            </div>
          </section>

          <section>
            <h2 className="mb-2 text-subsection text-ink">Top posts</h2>
            {report.top.length ? (
              <Card padded={false}>
                <Table>
                  <thead>
                    <tr>
                      <Th>Post</Th>
                      <Th>Channel</Th>
                      <Th>App video</Th>
                      <Th numeric>Views</Th>
                      <Th numeric>Score</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.top.map((p) => (
                      <tr key={p.id}>
                        <Td className="max-w-[320px]">
                          <a href={p.url} target="_blank" rel="noreferrer" className="line-clamp-1 break-all text-ink hover:underline" title={p.title || p.url}>
                            {p.title || p.url}
                          </a>
                          {p.publishedAt && <span className="text-caption text-ink-3">{shortDate(p.publishedAt)}</span>}
                        </Td>
                        <Td>
                          <Link href={`/channels/${p.channel.id}`} className="text-ink-2 hover:underline">
                            {PLATFORM_LABEL[p.channel.platform]} · {channelName(p.channel)}
                          </Link>
                        </Td>
                        <Td>
                          {p.run ? (
                            <Link href={`/runs/${p.run.id}`} className="inline-block max-w-[180px] truncate align-middle text-ink-2 hover:underline">
                              {p.run.name}
                            </Link>
                          ) : (
                            <span className="text-ink-4">–</span>
                          )}
                        </Td>
                        <Td numeric>{compact(p.views)}</Td>
                        <Td numeric>{p.score != null ? `×${p.score >= 10 ? Math.floor(p.score) : (Math.floor(p.score * 10) / 10).toFixed(1)}` : '–'}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Card>
            ) : (
              <p className="text-[13.5px] text-ink-3">Nothing came out on our channels in this period.</p>
            )}
          </section>

          <section>
            <h2 className="mb-1 text-subsection text-ink">App videos posted</h2>
            <p className="mb-3 text-[13.5px] text-ink-3">
              The {report.linked} post{report.linked === 1 ? '' : 's'} of this period linked to a video made in the app (Mark as published, Link to app video, a confirmed suggestion), by what it was made as. Views are as of the last scan.{' '}
              <b className="font-medium text-ink-2">×median</b> is how a post did against its own channel’s usual video (×1 = as usual, ×2 = twice), so big and small channels compare fairly;{' '}
              <b className="font-medium text-ink-2">Outliers</b> did far better than usual.
            </p>
            {report.linked ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <GroupTable title="Ad kind" rows={report.byKind} />
                <GroupTable title="Template" rows={report.byTemplate} />
                <GroupTable title="Product" rows={report.byProduct} />
                <GroupTable title="Made by" rows={report.byMaker} />
                <GroupTable title="Video model" rows={report.byVideoModel} />
              </div>
            ) : (
              <p className="text-[13.5px] text-ink-3">No post of this period is linked to an app video yet.</p>
            )}
          </section>

          {report.remakes.length > 0 && (
            <section>
              <h2 className="mb-1 text-subsection text-ink">Remakes against their original</h2>
              <p className="mb-3 text-[13.5px] text-ink-3">Our posts made from another channel’s video (Make one like it, or a project made from its link), next to that video.</p>
              <Card padded={false}>
                <Table>
                  <thead>
                    <tr>
                      <Th>Ours</Th>
                      <Th numeric>Views</Th>
                      <Th numeric>×median</Th>
                      <Th>Original</Th>
                      <Th numeric>Views</Th>
                      <Th numeric>×median</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.remakes.map((r) => (
                      <tr key={r.ours.url}>
                        <Td className="max-w-[260px]">
                          <a href={r.ours.url} target="_blank" rel="noreferrer" className="block truncate text-ink hover:underline" title={r.ours.title}>
                            {r.ours.title || 'Post'}
                          </a>
                          <span className="block truncate text-caption text-ink-3">
                            {PLATFORM_LABEL[r.ours.channel.platform]} · {channelName(r.ours.channel)} ·{' '}
                            <Link href={`/runs/${r.ours.run.id}`} className="hover:underline">
                              {r.ours.run.name}
                            </Link>
                          </span>
                        </Td>
                        <Td numeric>{compact(r.ours.views)}</Td>
                        <Td numeric>{times(r.ours.score)}</Td>
                        <Td className="max-w-[260px]">
                          <a href={r.original.url} target="_blank" rel="noreferrer" className="block truncate text-ink hover:underline" title={r.original.title}>
                            {r.original.title || 'Video'}
                          </a>
                          <span className="block truncate text-caption text-ink-3">
                            {PLATFORM_LABEL[r.original.channel.platform]} · {channelName(r.original.channel)}
                            {r.original.channel.kind === 'competitor' ? ' · competitor' : ''}
                          </span>
                        </Td>
                        <Td numeric>{compact(r.original.views)}</Td>
                        <Td numeric>{times(r.original.score)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Card>
            </section>
          )}
        </div>
      ) : null}
    </PageShell>
  );
}

/** One channel: its totals and a bar per week of views gained (hover a bar for its number). */
function ChannelCard({ c }: { c: ChannelReport }) {
  const W = 300;
  const H = 96;
  const pad = { top: 14, bottom: 18 };
  const max = Math.max(1, ...c.weeks.map((w) => w.views));
  const n = c.weeks.length;
  const slot = W / n;
  const bar = Math.max(4, Math.min(28, slot - 6));
  const y = (v: number) => H - pad.bottom - (v / max) * (H - pad.top - pad.bottom);
  const peak = c.weeks.reduce((a, b) => (b.views > a.views ? b : a), c.weeks[0]);
  // A label wider than its slot (90 days: ~14 narrow slots) is pinned to the chart's edge at the ends, so it is never cut off.
  const at = (i: number): { x: number; anchor: 'start' | 'middle' | 'end' } =>
    slot >= 34 ? { x: i * slot + slot / 2, anchor: 'middle' } : i === 0 ? { x: 1, anchor: 'start' } : i === n - 1 ? { x: W - 1, anchor: 'end' } : { x: i * slot + slot / 2, anchor: 'middle' };
  return (
    <Card>
      <div className="mb-2 flex items-center gap-2">
        <span className="size-2.5 rounded-full" style={{ background: channelColour(c.colour) }} aria-hidden />
        <Link href={`/channels/${c.id}`} className="min-w-0 truncate text-[15px] font-medium text-ink hover:underline">
          {PLATFORM_LABEL[c.platform]} · {channelName(c)}
        </Link>
      </div>
      <div className="mb-3 grid grid-cols-3 gap-2">
        <Stat label="Views gained" value={c.gained ? `+${compact(c.gained)}` : '–'} />
        <Stat label="Posts" value={String(c.posts)} />
        <Stat label="Median / post" value={compact(c.medianViews)} />
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label={`Views gained by week on ${channelName(c)}: ${c.weeks.map((w) => `${weekLabel(w.week)} ${w.views}`).join(', ')}`}>
        <line x1="0" x2={W} y1={H - pad.bottom} y2={H - pad.bottom} stroke="var(--color-line-strong)" strokeWidth="1" />
        {c.weeks.map((w, i) => {
          const x = i * slot + (slot - bar) / 2;
          const top = y(w.views);
          const h = H - pad.bottom - top;
          return (
            <g key={w.week}>
              {/* A wide invisible target, so hovering near a thin bar shows its number. */}
              <rect x={i * slot} y={0} width={slot} height={H - pad.bottom} fill="transparent">
                <title>{`Week of ${weekLabel(w.week)}: +${w.views.toLocaleString('en-US')} views`}</title>
              </rect>
              {h > 0 && <path d={roundedTop(x, top, bar, h, Math.min(4, bar / 2, h))} fill="var(--color-accent)" pointerEvents="none" />}
              {(n <= 6 || i === 0 || i === n - 1) && (
                <text x={at(i).x} y={H - 4} textAnchor={at(i).anchor} fontSize="10" fill="var(--color-ink-3)">
                  {weekLabel(w.week)}
                </text>
              )}
            </g>
          );
        })}
        {peak && peak.views > 0 && (
          <text x={at(c.weeks.indexOf(peak)).x} y={Math.max(10, y(peak.views) - 3)} textAnchor={at(c.weeks.indexOf(peak)).anchor} fontSize="10" fill="var(--color-ink-2)">
            {compact(peak.views)}
          </text>
        )}
      </svg>
    </Card>
  );
}

/** A bar anchored to the baseline with its top corners rounded. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-caption text-ink-3">{label}</p>
      <p className="truncate text-[15px] font-medium tabular-nums text-ink">{value}</p>
    </div>
  );
}

function GroupTable({ title, rows }: { title: string; rows: GroupRow[] }) {
  return (
    <Card padded={false}>
      <Table>
        <thead>
          <tr>
            <Th>{title}</Th>
            <Th numeric>Posts</Th>
            <Th numeric>Total views</Th>
            <Th numeric>Median</Th>
            <Th numeric>×median</Th>
            <Th numeric>Outliers</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <Td className="max-w-[200px] truncate" title={r.key}>
                {r.key}
              </Td>
              <Td numeric>{r.posts}</Td>
              <Td numeric>{compact(r.totalViews)}</Td>
              <Td numeric>{compact(r.medianViews)}</Td>
              <Td numeric className={r.medianScore != null && r.posts >= 3 ? (r.medianScore >= 1.5 ? 'text-success' : r.medianScore < 0.6 ? 'text-danger' : undefined) : undefined}>
                {times(r.medianScore)}
              </Td>
              <Td numeric>{r.outliers || '–'}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
