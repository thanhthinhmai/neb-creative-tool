// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/settings'); await page.waitForTimeout(1500);
  await page.getByRole('tab', { name: /Worker/ }).or(page.getByRole('link', { name: /^Worker/ })).first().click();
  await page.waitForTimeout(2500);
  log(page.url());
  await s('B-worker');
  const main = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 700);
  log(await main());
  const btn = page.getByRole('button', { name: 'Restart' });
  log('restart btn', await btn.count(), await btn.isDisabled().catch(() => 'n/a'));
  await btn.click();
  const t0 = Date.now();
  await page.waitForTimeout(700);
  log('toast', (await page.locator('[aria-live] ').innerText().catch(() => '')).slice(0, 200));
  await s('B-worker-restarting');
  let gone = false, back = false;
  for (let i = 0; i < 30; i++) {
    const t = await main();
    if (/Not running|No worker running/.test(t)) gone = true;
    if (gone && /Running · idle|Running · busy/.test(t)) { back = true; log('back after', (Date.now() - t0) / 1000, 's'); break; }
    await page.waitForTimeout(1000);
  }
  log('gone', gone, 'back', back);
  await s('B-worker-back');
  log(await main());
};
