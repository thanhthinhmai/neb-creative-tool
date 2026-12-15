import { PLATFORM_LABEL, type Platform } from './platform';
import { compact } from './format';

/**
 * The words and the once-only keys of the channel notices (./notices.ts), kept
 * pure for scripts/check-channels.ts. A key is claimed in channel_notices before
 * a notice goes out, so each is sent once — ever — however often it is asked.
 */

export const noticeKey = {
  /** A video tagged to a channel became ready: once per tag. */
  ready: (targetId: string) => `ready:${targetId}`,
  /** A competitor's video became an outlier: once per video. */
  outlier: (channelVideoId: string) => `outlier:${channelVideoId}`,
  /** Today's posts still to go out: once per brand per day. */
  digest: (brandId: string, day: string) => `digest:${brandId}:${day}`,
};

/** A date as its local day, "2026-12-18". */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const when = (d: Date) => d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const timeOf = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export interface NoticeChannel {
  platform: Platform;
  handle: string;
  name: string | null;
}
const channelWords = (c: NoticeChannel) => `${PLATFORM_LABEL[c.platform]} ${c.name && c.name !== c.handle ? `${c.name} (${c.handle})` : c.handle}`;

/** "Ready to post on TikTok @x: “Linen shirt” (managers: alice, bob) · planned Thu 18 Dec, 10:00. <link>" */
export function readyText(a: { channel: NoticeChannel; video: string; managers: string[]; plannedAt: Date | null; link: string }): string {
  const who = a.managers.length ? ` (managers: ${a.managers.join(', ')})` : ' (no manager yet)';
  const at = a.plannedAt ? ` · planned ${when(a.plannedAt)}` : ' · no time planned';
  return `Ready to post on ${channelWords(a.channel)}: “${a.video}”${who}${at}. ${a.link}`;
}

/** "New outlier on TikTok @rival: “title” — 120K views, ×6.2 median. <url>" */
export function outlierText(a: { channel: NoticeChannel; title: string; views: number | null; score: number | null; url: string }): string {
  const x = a.score == null ? '' : `, ×${a.score >= 10 ? Math.floor(a.score) : (Math.floor(a.score * 10) / 10).toFixed(1)} median`;
  return `New outlier on ${channelWords(a.channel)}: “${(a.title || 'untitled').slice(0, 120)}” — ${compact(a.views)} views${x}. ${a.url}`;
}

/** Today's posts still to go out, by channel: "To post today — TikTok @x: 10:00 “A”, 15:00 “B”; YouTube @y: 18:00 “C”." */
export function digestText(items: { channel: NoticeChannel; video: string; plannedAt: Date }[], link: string): string | null {
  if (!items.length) return null;
  const by = new Map<string, { c: NoticeChannel; list: { video: string; plannedAt: Date }[] }>();
  for (const i of items) {
    const k = `${i.channel.platform}|${i.channel.handle}`;
    const g = by.get(k) ?? { c: i.channel, list: [] };
    g.list.push(i);
    by.set(k, g);
  }
  const parts = [...by.values()].map((g) => `${channelWords(g.c)}: ${[...g.list].sort((a, b) => a.plannedAt.getTime() - b.plannedAt.getTime()).map((i) => `${timeOf(i.plannedAt)} “${i.video}”`).join(', ')}`);
  return `To post today (${items.length}) — ${parts.join('; ')}. ${link}`;
}

/** Outliers no older than this are news; older ones found on a first scan are history. */
export const OUTLIER_NEWS_DAYS = 14;
/** At most this many outlier notices per scan (a channel with many new hits sends the best). */
export const OUTLIERS_PER_SCAN = 5;

/**
 * Which of a competitor's outliers to tell about after a scan: not told before,
 * recent, best score first, at most OUTLIERS_PER_SCAN. A channel's first scan
 * tells nothing (everything on it is "new" then): those are only remembered.
 */
export function pickOutliers<T extends { id: string; score: number | null; at: Date }>(rows: T[], told: Set<string>, now: Date, firstScan: boolean): { send: T[]; remember: T[] } {
  const fresh = rows.filter((r) => !told.has(r.id));
  if (firstScan) return { send: [], remember: fresh };
  const recent = fresh.filter((r) => now.getTime() - r.at.getTime() <= OUTLIER_NEWS_DAYS * 86_400_000).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const send = recent.slice(0, OUTLIERS_PER_SCAN);
  // Old ones, and the ones past the cap, are remembered without a notice.
  return { send, remember: fresh.filter((r) => !send.includes(r)) };
}
