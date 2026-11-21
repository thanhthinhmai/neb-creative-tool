// @ts-nocheck
// Watches the open run page: logs status + auto-fix line when they change (elapsed time stripped), one shot per change.
const MAX = Number(process.env.WATCH_S || 500);
const STOP = process.env.STOP_RE ? new RegExp(process.env.STOP_RE, 'i') : /Ready to export|delivered|Run failed|Stopped|stopped/i;
export default async ({ page, shot, log }) => {
  const t0 = Date.now(); let last = '';
  while (Date.now() - t0 < MAX * 1000) {
    const t = await page.locator('main').innerText().catch(() => '');
    const lines = t.split('\n').filter(Boolean);
    const vi = lines.findIndex((l) => /Open in Editor|Approve the frames|Opens when/.test(l));
    const head = lines.slice(vi + 3, vi + 5).join(' | ').replace(/\d+m \d+s|\b\d+s\b/g, '');
    const auto = (lines.find((l) => /^Auto-fix:/.test(l)) || '').slice(0, 260);
    const vids = (t.match(/Animates each frame[^\n]*\n([^\n]*)/)?.[1] || '');
    const key = head + '#' + auto + '#' + vids;
    if (key !== last) { last = key; log(new Date().toISOString().slice(11, 19), head, '## videos:', vids, '## ', auto); await shot('watch'); }
    if (/unusual activity|Rights to use/i.test(t)) { log('!!! FLOW NOTICE'); await shot('flow-notice'); break; }
    if (STOP.test(head + ' ' + auto)) break;
    await page.waitForTimeout(10000);
  }
};
