import { ChannelLinkError, detectChannel, PLATFORM_LABEL, type ChannelKind, type Platform } from './platform';

/**
 * The rules of videos tagged to our channels (video_targets) and of who sees
 * what (channel_managers), kept pure so scripts/check-channels.ts checks them
 * and the browser can use them: the CSV `channel` column, member visibility,
 * a target's status changes, caption / hashtags / planned time as stored.
 */

// ── Statuses ────────────────────────────────────────────────────────────────

export const TARGET_STATUSES = ['planned', 'published', 'skipped'] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

/** What happens to a target: a post linked to it or unlinked, skipped by hand, or put back to post. */
export type TargetEvent = 'link' | 'unlink' | 'skip' | 'plan';

/**
 * A target's status after an event; null = not allowed (the message is for the
 * person: TARGET_REFUSED). A post linked always makes it published; unlinking
 * puts a published one back to planned; a published one is never skipped or
 * planned by hand (unlink its post instead).
 */
export function nextStatus(current: TargetStatus, event: TargetEvent): TargetStatus | null {
  switch (event) {
    case 'link':
      return 'published';
    case 'unlink':
      return current === 'published' ? 'planned' : current;
    case 'skip':
      return current === 'published' ? null : 'skipped';
    case 'plan':
      return current === 'published' ? null : 'planned';
  }
}

export const TARGET_REFUSED = 'It is already posted there: unlink the post on the channel page first.';

// ── What posting will need ──────────────────────────────────────────────────

export const CAPTION_MAX = 2200;

export const cleanCaption = (v: unknown): string | null => {
  const s = String(v ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, CAPTION_MAX);
  return s || null;
};

/** "summer, #linen  shirt" → "#summer #linen #shirt": each tag once, with its #, one space between. */
export function cleanHashtags(v: unknown): string | null {
  const tags: string[] = [];
  for (const raw of String(v ?? '').split(/[\s,;]+/)) {
    const t = raw.replace(/^#+/, '').trim();
    if (!t) continue;
    const tag = `#${t}`;
    if (!tags.some((x) => x.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return tags.join(' ').slice(0, 1000) || null;
}

/** A planned time from a body: left out = undefined, null or "" = null, else a valid date or an error. */
export function readPlannedAt(v: unknown): Date | null | undefined | { error: string } {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return { error: 'plannedAt must be a date and time (ISO, e.g. 2026-12-18T10:00:00+07:00).' };
  return d;
}

// ── The CSV `channel` column ────────────────────────────────────────────────

export interface ChannelRef {
  id: string;
  platform: Platform;
  url: string;
  handle: string;
  name: string | null;
}

const bare = (h: string) => h.trim().replace(/^@/, '').toLowerCase();
const PLATFORM_WORDS: Record<string, Platform> = { tiktok: 'tiktok', tt: 'tiktok', youtube: 'youtube', yt: 'youtube', instagram: 'instagram', ig: 'instagram', facebook: 'facebook', fb: 'facebook' };

/**
 * A `channel` cell of an import file → our channels it names. Several are
 * separated by `|`. Each is a channel link (matched as /channels writes it), a
 * handle ("@brand", "brand") or a name; "TikTok @brand" or "tiktok:@brand" picks
 * the platform when the same handle is on two. What is not one of `channels`
 * (our own channels) comes back as a problem, worded like the other row problems.
 */
export function matchChannelCell(cell: string, channels: ChannelRef[]): { ids: string[]; problems: string[] } {
  const ids: string[] = [];
  const problems: string[] = [];
  for (const raw of String(cell ?? '').split('|')) {
    const token = raw.trim();
    if (!token) continue;
    let hits: ChannelRef[] = [];
    if (/^https?:\/\//i.test(token) || /\.(com|be|am)\//i.test(token)) {
      try {
        const link = detectChannel(token);
        hits = channels.filter((c) => c.url === link.url);
      } catch (e) {
        problems.push(`channel "${token}": ${e instanceof ChannelLinkError ? e.message.replace(/\.$/, '') : 'not a channel link'}`);
        continue;
      }
    } else {
      // "TikTok @brand", "tiktok:@brand", "@brand", "Brand name"
      const m = /^([a-z]+)\s*[:\s]\s*(.+)$/i.exec(token);
      const platform = m ? PLATFORM_WORDS[m[1].toLowerCase()] : undefined;
      const who = platform ? m![2] : token;
      const pool = platform ? channels.filter((c) => c.platform === platform) : channels;
      hits = pool.filter((c) => bare(c.handle) === bare(who));
      if (!hits.length) hits = pool.filter((c) => (c.name ?? '').trim().toLowerCase() === who.trim().toLowerCase());
    }
    if (!hits.length) problems.push(`unknown channel "${token}" (not one of Our channels on Channels)`);
    else if (hits.length > 1)
      problems.push(`channel "${token}" fits several (${hits.map((c) => `${PLATFORM_LABEL[c.platform]} ${c.handle}`).join(' / ')}): write the link or "TikTok ${token}"`);
    else if (!ids.includes(hits[0].id)) ids.push(hits[0].id);
  }
  return { ids, problems };
}

// ── Who sees what ───────────────────────────────────────────────────────────

/** The signed-in person as the visibility rules need them; null = no one signed in (no users yet): nothing is hidden. */
export type Viewer = { id: string; role: 'owner' | 'member' } | null;

/** The owner (or no sign-in at all) sees every video and channel. */
export const seesAll = (viewer: Viewer): boolean => !viewer || viewer.role === 'owner';

/**
 * Does a member see this video in the library? Theirs (they made it), or tagged
 * to one of the channels they manage. The owner sees all of them.
 */
export function videoVisible(viewer: Viewer, video: { createdBy: string | null; channelIds: string[] }, managed: readonly string[]): boolean {
  if (seesAll(viewer)) return true;
  if (video.createdBy && video.createdBy === viewer!.id) return true;
  return video.channelIds.some((c) => managed.includes(c));
}

/** Does a member see this channel? Every competitor; of ours, the ones they manage. */
export function channelVisible(viewer: Viewer, channel: { id: string; kind: ChannelKind | string }, managed: readonly string[]): boolean {
  if (seesAll(viewer)) return true;
  return channel.kind !== 'own' || managed.includes(channel.id);
}

/** Our channels for a picker: the ones this person manages first, each group in its own order. */
export function managedFirst<T extends { id: string }>(list: T[], managed: readonly string[]): (T & { managed: boolean })[] {
  const marked = list.map((c) => ({ ...c, managed: managed.includes(c.id) }));
  return [...marked.filter((c) => c.managed), ...marked.filter((c) => !c.managed)];
}

// ── Library filters ─────────────────────────────────────────────────────────

export const POSTING_FILTERS = ['all', 'planned', 'published', 'skipped'] as const;
export type PostingFilter = (typeof POSTING_FILTERS)[number];

/** "2026-12-01" as a local day, or null. */
export function readDay(v: string | undefined | null): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : v;
}

/** A custom from–to range as the instants it covers: from the start of `from` to the end of `to` (local days); either may be open. Swapped when given backwards. */
export function dayRange(from: string | null, to: string | null): { start: Date | null; end: Date | null } {
  let a = readDay(from);
  let b = readDay(to);
  if (a && b && a > b) [a, b] = [b, a];
  const start = a ? new Date(`${a}T00:00:00`) : null;
  let end: Date | null = null;
  if (b) {
    end = new Date(`${b}T00:00:00`);
    end.setDate(end.getDate() + 1);
  }
  return { start, end };
}

// ── The library card's chips ────────────────────────────────────────────────

export interface TargetChip {
  /** video_targets.id; null for a post filed before tags existed (no target row). */
  id: string | null;
  channelId: string;
  platform: Platform;
  /** The channel's name, else its handle. */
  channel: string;
  status: TargetStatus;
  plannedAt: string | null;
  /** The linked post, when published. */
  url: string | null;
  views: number | null;
}

const STATUS_WORD: Record<TargetStatus, string> = { planned: 'to post', published: 'posted', skipped: 'skipped' };

/** "TikTok @x · to post · 18/12 10:00", "TikTok @x · posted · 25K views", "TikTok @x · skipped" (`when` writes the time: format.ts chipWhen on the card). */
export function chipText(c: TargetChip, compact: (n: number | null) => string, when: (iso: string) => string): string {
  const parts = [`${PLATFORM_LABEL[c.platform]} ${c.channel}`, STATUS_WORD[c.status]];
  if (c.status === 'planned' && c.plannedAt) parts.push(when(c.plannedAt));
  if (c.status === 'published' && c.views != null) parts.push(`${compact(c.views)} views`);
  return parts.join(' · ');
}

/**
 * Chips in the order the card shows them: posted, then to post (soonest first,
 * no time last), then skipped. Posted first so a posted chip is never behind
 * "+N" while to-post chips show.
 */
export function sortChips<T extends Pick<TargetChip, 'status' | 'plannedAt' | 'channel'>>(list: T[]): T[] {
  const rank: Record<TargetStatus, number> = { published: 0, planned: 1, skipped: 2 };
  return [...list].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.plannedAt ?? '9999').localeCompare(b.plannedAt ?? '9999') ||
      a.channel.localeCompare(b.channel),
  );
}

// ── The same video twice on one platform ────────────────────────────────────

export interface DupChannel {
  id: string;
  platform: Platform;
  /** The handle, or the name when there is one (as people say it). */
  label: string;
}

export interface DupWarning {
  platform: Platform;
  /** Where it already is (tagged to post, or posted). */
  on: DupChannel;
  onStatus: 'planned' | 'published';
  /** Where it would go again. */
  again: DupChannel;
}

/**
 * Tagging a video for (or marking it posted on) `adding`, when it is already
 * tagged or posted on `existing` — or two of `adding` are on one platform: one
 * warning per (new channel, channel it is already on) on the same platform.
 * Skipped tags do not count. Platforms are often unhappy with the same video
 * twice; this warns, it never refuses.
 */
export function duplicateWarnings(adding: DupChannel[], existing: { channel: DupChannel; status: TargetStatus }[]): DupWarning[] {
  const out: DupWarning[] = [];
  const have = existing.filter((e) => e.status !== 'skipped');
  const haveIds = new Set(have.map((e) => e.channel.id));
  const fresh = adding.filter((a, i) => !haveIds.has(a.id) && adding.findIndex((x) => x.id === a.id) === i);
  for (let i = 0; i < fresh.length; i++) {
    const a = fresh[i];
    for (const e of have)
      if (e.channel.platform === a.platform && e.channel.id !== a.id) out.push({ platform: a.platform, on: e.channel, onStatus: e.status === 'published' ? 'published' : 'planned', again: a });
    // Two new ones on one platform: the second is the "again".
    for (const b of fresh.slice(0, i)) if (b.platform === a.platform) out.push({ platform: a.platform, on: b, onStatus: 'planned', again: a });
  }
  return out;
}

/** "This video is already on TikTok @x — post it again on @y?" */
export function duplicateText(w: DupWarning): string {
  return `This video is already ${w.onStatus === 'published' ? 'on' : 'planned for'} ${PLATFORM_LABEL[w.platform]} ${w.on.label} — post it again on ${w.again.label}?`;
}
