/**
 * The posting calendar's arithmetic (/channels/calendar), pure and safe in the
 * browser, checked by scripts/check-channels.ts: weeks start on Monday, days are
 * the viewer's local days, a month is shown as whole weeks.
 */

export type CalendarView = 'week' | 'month';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** "2026-12-18": a local day, the key items are grouped by. */
export function dayKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "2026-12-18" → that local day's midnight; null when it is not a day. */
export function readDayKey(s: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}

/** The Monday (00:00 local) of the week `d` is in. */
export function weekStart(d: Date): Date {
  const day = startOfDay(d);
  return addDays(day, -((day.getDay() + 6) % 7));
}

/** The days a view shows around `anchor`: 7 for a week; whole weeks Monday–Sunday covering the month. */
export function viewDays(view: CalendarView, anchor: Date): Date[] {
  if (view === 'week') {
    const s = weekStart(anchor);
    return Array.from({ length: 7 }, (_, i) => addDays(s, i));
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const s = weekStart(first);
  const end = addDays(weekStart(last), 7);
  const out: Date[] = [];
  for (let d = s; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The instants a view covers: [from, to). */
export function viewRange(view: CalendarView, anchor: Date): { from: Date; to: Date } {
  const days = viewDays(view, anchor);
  return { from: days[0], to: addDays(days[days.length - 1], 1) };
}

/** The anchor of the previous (-1) or next (+1) week or month. */
export function shiftAnchor(view: CalendarView, anchor: Date, by: number): Date {
  return view === 'week' ? addDays(anchor, 7 * by) : new Date(anchor.getFullYear(), anchor.getMonth() + by, 1);
}

/** Items by local day, each day's in time order; items without a time are left out. */
export function byDay<T extends { plannedAt: string | null }>(items: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const i of items) {
    if (!i.plannedAt) continue;
    const k = dayKey(new Date(i.plannedAt));
    const list = out.get(k) ?? [];
    list.push(i);
    out.set(k, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.plannedAt!.localeCompare(b.plannedAt!));
  return out;
}

/** "15–21 Dec 2026", "29 Dec 2026 – 4 Jan 2027", "December 2026". */
export function viewTitle(view: CalendarView, anchor: Date): string {
  if (view === 'month') return anchor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const days = viewDays('week', anchor);
  const a = days[0];
  const b = days[6];
  const dm = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (a.getFullYear() !== b.getFullYear()) return `${dm(a)} ${a.getFullYear()} – ${dm(b)} ${b.getFullYear()}`;
  if (a.getMonth() !== b.getMonth()) return `${dm(a)} – ${dm(b)} ${b.getFullYear()}`;
  return `${a.getDate()}–${dm(b)} ${b.getFullYear()}`;
}

/**
 * A colour per channel, in a fixed order (the dataviz reference palette's
 * categorical slots), by the channel's place in the list of our channels, so a
 * channel keeps its colour when others are filtered out. Past eight, the
 * colours repeat and the legend's names tell them apart.
 */
export const CHANNEL_COLOURS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'] as const;
export const channelColour = (index: number) => CHANNEL_COLOURS[((index % CHANNEL_COLOURS.length) + CHANNEL_COLOURS.length) % CHANNEL_COLOURS.length];
