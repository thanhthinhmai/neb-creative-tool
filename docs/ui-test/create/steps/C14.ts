// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/settings?tab=worker');
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1500);
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const btn = page.getByRole('button', { name: /Restart/ });
    const dis = await btn.count() ? await btn.isDisabled() : 'none';
    if (/Running · busy/.test(t)) { log('BUSY seen; restart disabled =', dis, 'title=', await btn.getAttribute('title')); await shot('B-worker-busy'); return; }
  }
  log('busy not seen');
};
