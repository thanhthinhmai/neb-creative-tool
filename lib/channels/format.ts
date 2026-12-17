/** Display helpers for /channels, safe in the browser (no server imports). */
import { PLATFORM_LABEL, type Platform } from './platform';

/** 1234 → "1.2K", 3400000 → "3.4M"; null → "–". */
export function compact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  const f = (x: number, s: string) => `${x >= 100 ? Math.round(x) : +x.toFixed(1)}${s}`;
  if (a >= 1e9) return f(n / 1e9, 'B');
  if (a >= 1e6) return f(n / 1e6, 'M');
  if (a >= 1e4) return f(n / 1e3, 'K');
  return n.toLocaleString('en-US');
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date. */
export function ago(iso: string | Date | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const t = new Date(iso);
  const s = Math.max(0, (now.getTime() - t.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 30 * 86400) {
    const d = Math.round(s / 86400);
    return `${d} day${d === 1 ? '' : 's'} ago`;
  }
  return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A date as "12 Dec 2026". */
export function shortDate(iso: string | Date | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '–';
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * The library's one date style (card date and chip time agree): "16/12/2026",
 * day first, local time. Built by hand so every runtime writes it the same.
 */
export function cardDate(iso: string | Date): string {
  const d = new Date(iso);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** A chip's planned time in the same style, short enough for the 4-column grid: "16/12 19:30". */
export function chipWhen(iso: string | Date): string {
  const d = new Date(iso);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** A channel's name with its handle, so two channels with one name differ: "Shop VN (@shopvn)", or "@shopvn". */
export function channelName(c: { handle: string; name: string | null | undefined }): string {
  const name = (c.name ?? '').trim();
  const same = name.replace(/^@/, '').toLowerCase() === c.handle.replace(/^@/, '').toLowerCase();
  return name && !same ? `${name} (${c.handle})` : c.handle;
}

/**
 * A channel as pickers name it, handle always shown so two channels with one
 * name differ: "TikTok · Shop VN (@shopvn)", or "TikTok · @shopvn" with no name
 * (or a name that only repeats the handle).
 */
export function channelPickLabel(c: { platform: Platform; handle: string; name: string | null | undefined }): string {
  return `${PLATFORM_LABEL[c.platform] ?? c.platform} · ${channelName(c)}`;
}
