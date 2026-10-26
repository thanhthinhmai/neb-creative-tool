/**
 * When a service says its limit ends, read from its own words (best effort,
 * local time): "try again after 4:12 PM", "at 16:05", "in 2 hours",
 * "resets in 3 days", "in 45 minutes". Null when the words give no time.
 */
export function parseResetAt(text: string, now: Date = new Date()): number | null {
  const t = text.replace(/\s+/g, ' ');

  // A span: "in 2 hours", "after 30 minutes", "resets in 3 days", "in 1 hour and 20 minutes".
  const span = /\b(?:in|after|within)\s+((?:\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|d)\b(?:\s*(?:and|,)?\s*)?)+)/i.exec(t);
  if (span) {
    const unitMs: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    let ms = 0;
    for (const [, n, u] of span[1].matchAll(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|d)\b/gi)) {
      const key = /^s/i.test(u) ? 's' : /^m/i.test(u) ? 'm' : /^h/i.test(u) ? 'h' : 'd';
      ms += Number(n) * unitMs[key];
    }
    if (ms > 0) return now.getTime() + ms;
  }

  // A clock time: "after 4:12 PM", "at 16:05", "until 9 AM" — today, or tomorrow when already past.
  const clock = /\b(?:after|at|until|by)\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=[\s.,;!)]|$)/i.exec(t);
  if (clock && (clock[2] || clock[3])) {
    let h = Number(clock[1]);
    const m = Number(clock[2] ?? 0);
    const ap = clock[3]?.replace(/\./g, '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || m > 59) return null;
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (/\btomorrow\b/i.test(t) || at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  return null;
}
