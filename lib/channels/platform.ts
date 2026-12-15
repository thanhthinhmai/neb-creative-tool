/**
 * Which platform a pasted link is on, and the one way each channel link is
 * written (so the same channel pasted twice is found twice, not added twice).
 * Pure: scripts/check-channels.ts checks it.
 */

export const PLATFORMS = ['tiktok', 'youtube', 'instagram', 'facebook'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const KINDS = ['own', 'competitor'] as const;
export type ChannelKind = (typeof KINDS)[number];

export const PLATFORM_LABEL: Record<Platform, string> = { tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' };

/** Platforms whose channel list yt-dlp reads without a sign-in. Instagram and Facebook: videos are added by link. */
export const LISTABLE: Record<Platform, boolean> = { tiktok: true, youtube: true, instagram: false, facebook: false };

export interface ChannelLink {
  platform: Platform;
  /** Normalized profile link: what is stored and compared. */
  url: string;
  /** @name, a channel id or a page name, as shown on the card. */
  handle: string;
}

/** A link that is not a channel we can follow; the message is for the person. */
export class ChannelLinkError extends Error {}

function parse(raw: string): URL {
  const s = String(raw ?? '').trim();
  if (!s) throw new ChannelLinkError('Paste the link to a channel or profile.');
  try {
    // "tiktok.com/@name" without https:// is fine too.
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
    // Words ("hello world") are not an address: a link has no spaces and a dotted host.
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || /\s/.test(s) || !u.hostname.includes('.')) throw new Error();
    return u;
  } catch {
    throw new ChannelLinkError('That is not a link. Paste the full address of the channel (https://…).');
  }
}

const host = (u: URL) => u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');

/** The platform a link's host belongs to, or null. */
export function platformOfHost(link: string): Platform | null {
  let u: URL;
  try {
    u = parse(link);
  } catch {
    return null;
  }
  const h = host(u);
  if (h === 'tiktok.com' || h.endsWith('.tiktok.com')) return 'tiktok';
  if (h === 'youtube.com' || h === 'youtu.be' || h.endsWith('.youtube.com')) return 'youtube';
  if (h === 'instagram.com' || h === 'instagr.am') return 'instagram';
  if (h === 'facebook.com' || h === 'fb.com' || h === 'fb.watch' || h.endsWith('.facebook.com')) return 'facebook';
  return null;
}

const segs = (u: URL) => u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
const HANDLE = /^[\w.-]{1,100}$/;

/** Instagram paths that are not a profile. */
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'direct', 'about', 'legal', 'developer']);
/** Facebook paths that are not a page. */
const FB_RESERVED = new Set(['watch', 'reel', 'reels', 'groups', 'share', 'login', 'login.php', 'events', 'marketplace', 'gaming', 'stories', 'photo', 'photo.php', 'video.php', 'story.php', 'permalink.php', 'hashtag', 'search', 'pages', 'people']);

/**
 * A pasted channel or profile link → its platform and normalized link. Accepts
 * a profile's tab (YouTube /shorts, Facebook /reels) and a TikTok video link
 * (its profile is in the path). Throws ChannelLinkError with what to paste instead.
 */
export function detectChannel(raw: string): ChannelLink {
  const u = parse(raw);
  const platform = platformOfHost(u.toString());
  if (!platform) throw new ChannelLinkError('Only TikTok, YouTube, Instagram and Facebook channels can be added. Paste the channel or profile link from one of those.');
  const p = segs(u);
  const oneVideo = 'That is a link to one video. Paste the link to the channel or profile itself.';

  if (platform === 'tiktok') {
    if (host(u) !== 'tiktok.com') throw new ChannelLinkError('That is a short share link. Open it, then copy the profile link (tiktok.com/@name).');
    const at = p[0];
    if (!at?.startsWith('@') || !HANDLE.test(at.slice(1))) throw new ChannelLinkError('Paste a TikTok profile link: tiktok.com/@name.');
    const handle = at.slice(1).toLowerCase();
    return { platform, url: `https://www.tiktok.com/@${handle}`, handle: `@${handle}` };
  }

  if (platform === 'youtube') {
    if (host(u) === 'youtu.be' || p[0] === 'watch' || p[0] === 'shorts' || p[0] === 'live' || p[0] === 'embed') throw new ChannelLinkError(oneVideo);
    if (p[0]?.startsWith('@') && HANDLE.test(p[0].slice(1))) {
      const handle = p[0].slice(1).toLowerCase();
      return { platform, url: `https://www.youtube.com/@${handle}`, handle: `@${handle}` };
    }
    // Channel ids are case-sensitive (UC…); /c/ and /user/ names are not.
    if (p[0] === 'channel' && p[1] && /^UC[\w-]{10,}$/.test(p[1])) return { platform, url: `https://www.youtube.com/channel/${p[1]}`, handle: p[1] };
    if ((p[0] === 'c' || p[0] === 'user') && p[1] && HANDLE.test(p[1])) {
      const name = p[1].toLowerCase();
      return { platform, url: `https://www.youtube.com/${p[0]}/${name}`, handle: name };
    }
    throw new ChannelLinkError('Paste a YouTube channel link: youtube.com/@name (or /channel/…).');
  }

  if (platform === 'instagram') {
    const name = p[0];
    if (name && ['p', 'reel', 'reels', 'tv'].includes(name.toLowerCase())) throw new ChannelLinkError(oneVideo);
    if (!name || IG_RESERVED.has(name.toLowerCase()) || !HANDLE.test(name)) throw new ChannelLinkError('Paste an Instagram profile link: instagram.com/name.');
    const handle = name.toLowerCase();
    return { platform, url: `https://www.instagram.com/${handle}/`, handle: `@${handle}` };
  }

  // Facebook
  if (host(u) === 'fb.watch') throw new ChannelLinkError(oneVideo);
  if (p[0] === 'profile.php') {
    const id = u.searchParams.get('id');
    if (!id || !/^\d+$/.test(id)) throw new ChannelLinkError('Paste a Facebook page link: facebook.com/pagename.');
    return { platform, url: `https://www.facebook.com/profile.php?id=${id}`, handle: id };
  }
  // facebook.com/people/<name>/<id>: a profile without a page name, the same one as profile.php?id=<id>.
  if (p[0] === 'people' && /^\d+$/.test(p[2] ?? '')) return { platform, url: `https://www.facebook.com/profile.php?id=${p[2]}`, handle: p[2] };
  const name = p[0];
  if (name && ['watch', 'reel', 'video.php', 'story.php', 'photo.php', 'photo'].includes(name.toLowerCase())) throw new ChannelLinkError(oneVideo);
  if (!name || FB_RESERVED.has(name.toLowerCase()) || !HANDLE.test(name)) throw new ChannelLinkError('Paste a Facebook page link: facebook.com/pagename.');
  const handle = name.toLowerCase();
  return { platform, url: `https://www.facebook.com/${handle}`, handle };
}

/**
 * The links to list a channel's videos from. YouTube keeps Shorts and long
 * videos on separate tabs: both are read and merged.
 */
export function listingUrls(c: Pick<ChannelLink, 'platform' | 'url'>): string[] {
  if (c.platform === 'youtube') return [`${c.url}/shorts`, `${c.url}/videos`];
  return [c.url];
}

/**
 * The platform's id of one video from its link (null when the link does not
 * carry one we know): what makes a video added by hand and the same video
 * found by a scan one row.
 */
export function videoIdFromUrl(raw: string): { platform: Platform; id: string | null } | null {
  let u: URL;
  try {
    u = parse(raw);
  } catch {
    return null;
  }
  const platform = platformOfHost(u.toString());
  if (!platform) return null;
  const p = segs(u);
  const h = host(u);
  let id: string | null = null;
  if (platform === 'youtube') {
    if (h === 'youtu.be') id = p[0] ?? null;
    else if (p[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'live', 'embed'].includes(p[0] ?? '')) id = p[1] ?? null;
    if (id && !/^[\w-]{6,20}$/.test(id)) id = null;
  } else if (platform === 'tiktok') {
    const i = p.findIndex((s) => s === 'video' || s === 'photo');
    id = i >= 0 && /^\d{6,}$/.test(p[i + 1] ?? '') ? p[i + 1] : null;
  } else if (platform === 'instagram') {
    const i = p.findIndex((s) => ['p', 'reel', 'reels', 'tv'].includes(s));
    id = i >= 0 && /^[\w-]{5,}$/.test(p[i + 1] ?? '') ? p[i + 1] : null;
  } else {
    const v = u.searchParams.get('v') ?? u.searchParams.get('story_fbid');
    if (v && /^\d+$/.test(v)) id = v;
    else {
      const i = p.findIndex((s) => s === 'reel' || s === 'videos');
      // /reel/<id>, /videos/<id>, /<page>/videos/<slug>/<id>
      const tail = i >= 0 ? p.slice(i + 1).reverse().find((s) => /^\d{6,}$/.test(s)) : undefined;
      id = tail ?? null;
    }
  }
  return { platform, id };
}

/** A video link as stored: the parsed link without tracking parameters (YouTube keeps ?v=, Facebook ?v= and ?id=). */
export function cleanVideoUrl(raw: string): string {
  const u = parse(raw);
  const keep = new URLSearchParams();
  for (const k of ['v', 'id', 'story_fbid']) {
    const v = u.searchParams.get(k);
    if (v) keep.set(k, v);
  }
  u.search = keep.toString() ? `?${keep.toString()}` : '';
  u.hash = '';
  return u.toString();
}
