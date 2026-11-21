// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=qc'); await page.waitForTimeout(3500);
  for (const name of [/^Autopilot: approve, export/, /^Auto-fix red frames and clips/]) {
    const sw = page.getByRole('switch', { name });
    const n = await sw.count();
    log(name, 'count', n, n ? await sw.first().getAttribute('aria-checked') : '');
    if (n && (await sw.first().getAttribute('aria-checked')) === 'true') { await sw.first().click(); await page.waitForTimeout(1500); }
  }
  await page.reload(); await page.waitForTimeout(3000);
  await shot('a3-autofix-off');
};
