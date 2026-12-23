import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ytdlpPath } from '../tools/ytdlp';
import { isYouTube, refusesUs, restMessage, restYouTube, youTubeRest, youTubeTurn } from './youTubeRest';

const exec = promisify(execFile);

/**
 * Finding references worth cloning, by views — no AI, no sign-in. Idea from
 * github.com/kelano86/reverse-video: a creator's video that did several times
 * the views of their usual one is what their audience responded to, and the
 * one worth copying.
 *
 *   outliers   a channel or profile's latest videos (yt-dlp --flat-playlist: the
 *              list only, nothing downloaded), each scored against the channel's
 *              median views.
 *   replayed   YouTube's "most replayed" curve for one video: the stretch people
 *              rewatch — the hook worth copying.
 *
 * Never uses cookies or a signed-in browser: a list that needs one is refused
 * with the reason ("Free means free": nothing signs in on the user's behalf).
 */

const TIMEOUT_MS = 90_000;
export const DISCOVER_LIMITS = {
  /** Videos read from the channel. */
  max: 40,
  /** A video with at least this many times the channel's median views is an outlier. */
  outlier: 3,
} as const;

export interface ChannelVideo {
  id: string;
  url: string;
  title: string;
  views: number | null;
  durationS: number | null;
  /** Views ÷ the channel's median views (null without views). */
  score: number | null;
  outlier: boolean;
}

export interface ChannelScan {
  channel: string;
  /** The median views of the videos read. */
  medianViews: number | null;
  videos: ChannelVideo[];
}

function checkLink(raw: string): string {
  const s = raw.trim();
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error('Paste a full link to a channel or profile (https://…).');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Paste a full link to a channel or profile (https://…).');
  return u.toString();
}

/**
 * Run yt-dlp (no cookies, no config) and return its output; a failure becomes
 * an Error with a message for the person. Shared with lib/channels/scan.ts.
 * YouTube is asked one at a time, and not at all while it refuses us (youTubeRest.ts).
 */
export async function ytdlp(args: string[], timeoutMs: number = TIMEOUT_MS): Promise<string> {
  return args.some(isYouTube) ? youTubeTurn(() => runYtdlp(args, timeoutMs, true)) : runYtdlp(args, timeoutMs, false);
}

async function runYtdlp(args: string[], timeoutMs: number, youTube: boolean): Promise<string> {
  const bin = await ytdlpPath();
  try {
    const { stdout, stderr } = await exec(bin, ['--no-update', '--ignore-config', ...args], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    // With --ignore-no-formats-error a refusal is only a warning, and the numbers come back empty.
    if (youTube && refusesUs(String(stderr))) restYouTube();
    return String(stdout);
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const said = String(e.stderr ?? '');
    if (youTube && refusesUs(said)) {
      restYouTube();
      throw new Error(restMessage(youTubeRest() ?? new Date()));
    }
    const errors = said.split('\n').filter((l) => l.includes('ERROR'));
    const text = (errors.join(' ') || said || e.message || '').toLowerCase();
    if (text.includes('login') || text.includes('log in') || text.includes('cookies') || text.includes('private')) throw new Error('This site shows that list only to a signed-in account. Open the videos yourself and paste the link of the one you want.');
    if (text.includes('unsupported url')) throw new Error('That site is not supported for listing videos.');
    const last = errors.pop();
    throw new Error(last ? last.trim().replace(/^ERROR:\s*/, '').slice(0, 300) : 'The list could not be read.');
  }
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

/** One video's views against the channel's median: ×N, and whether that makes it an outlier. Pure. */
export function scoreOf(views: number | null | undefined, med: number | null | undefined): { score: number | null; outlier: boolean } {
  const score = views != null && med ? +(views / med).toFixed(2) : null;
  return { score, outlier: score != null && score >= DISCOVER_LIMITS.outlier };
}

/** Score a list of videos against its median views. Pure: what the tests check. */
export function scoreVideos(rows: Omit<ChannelVideo, 'score' | 'outlier'>[]): { medianViews: number | null; videos: ChannelVideo[] } {
  const med = median(rows.map((r) => r.views).filter((v): v is number => v != null && v >= 0));
  const videos = rows.map((r) => ({ ...r, ...scoreOf(r.views, med) }));
  videos.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return { medianViews: med, videos };
}

/** A channel or profile's latest videos, best by views against the channel's median first. */
export async function scanChannel(link: string, max: number = DISCOVER_LIMITS.max): Promise<ChannelScan> {
  const channel = checkLink(link);
  const n = Math.max(5, Math.min(100, Math.round(max)));
  const out = await ytdlp(['--flat-playlist', '-I', `1:${n}`, '--print', '%(.{id,url,webpage_url,title,view_count,duration})j', channel]);
  const rows = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as { id?: string; url?: string; webpage_url?: string; title?: string; view_count?: number | null; duration?: number | null };
      } catch {
        return null;
      }
    })
    .filter((r): r is NonNullable<typeof r> => Boolean(r?.id))
    .map((r) => ({
      id: String(r.id),
      url: String(r.webpage_url || r.url || ''),
      title: String(r.title ?? '').slice(0, 200),
      views: typeof r.view_count === 'number' ? r.view_count : null,
      durationS: typeof r.duration === 'number' ? r.duration : null,
    }))
    .filter((r) => /^https?:\/\//.test(r.url));
  if (!rows.length) throw new Error('No videos found at that link. Paste the channel or profile page (its videos tab).');
  return { channel, ...scoreVideos(rows) };
}

export interface Replayed {
  /** The most rewatched stretch, seconds. */
  startS: number;
  endS: number;
  /** Its height on the curve (0–1). */
  value: number;
  /** The whole curve, for a chart. */
  curve: { startS: number; endS: number; value: number }[];
}

/** The stretch with the highest rewatch value after the opening, widened over neighbours at ≥ 80% of the peak. Pure. */
export function peakOf(curve: Replayed['curve']): Replayed | null {
  if (!curve.length) return null;
  // The opening is always near the top (everyone sees it): look past the first 5%, when there is more.
  const from = curve.findIndex((c) => c.startS >= 0.05 * curve[curve.length - 1].endS);
  const first = from > 0 ? from : 0;
  let top = first;
  for (let i = first + 1; i < curve.length; i++) if (curve[i].value > curve[top].value) top = i;
  const peak = curve[top].value;
  let a = top;
  let b = top;
  while (a > first && curve[a - 1].value >= 0.8 * peak) a--;
  while (b + 1 < curve.length && curve[b + 1].value >= 0.8 * peak) b++;
  return { startS: curve[a].startS, endS: curve[b].endS, value: +peak.toFixed(3), curve };
}

/** YouTube's most-replayed curve for a video; null when the site has none (too few views, not YouTube). */
export async function mostReplayed(link: string): Promise<Replayed | null> {
  const url = checkLink(link);
  const out = await ytdlp(['--skip-download', '--no-playlist', '--print', '%(heatmap)j', url]);
  let heat: unknown;
  try {
    heat = JSON.parse(out.trim().split('\n').pop() ?? 'null');
  } catch {
    return null;
  }
  if (!Array.isArray(heat)) return null;
  const curve = heat
    .map((h) => h as { start_time?: number; end_time?: number; value?: number })
    .filter((h) => typeof h.start_time === 'number' && typeof h.end_time === 'number' && typeof h.value === 'number')
    .map((h) => ({ startS: +h.start_time!.toFixed(2), endS: +h.end_time!.toFixed(2), value: +h.value!.toFixed(3) }));
  return peakOf(curve);
}
