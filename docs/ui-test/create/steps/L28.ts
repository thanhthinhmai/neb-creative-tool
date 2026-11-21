// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL(/\/login/, { timeout: 15000 });
  log('signed out', page.url());
  await page.goto('http://127.0.0.1:3211/share/video/1dadc15b1aa41d594fe54d26'); await page.waitForTimeout(3000);
  log('share url', page.url());
  await s('L-share-signed-out');
  log((await page.locator('body').innerText()).slice(0, 1500));
  const v = page.locator('video');
  log('videos', await v.count());
  if (await v.count()) {
    await v.first().evaluate(x => { x.muted = true; return x.play(); });
    await page.waitForTimeout(1500);
    log(await v.first().evaluate(x => ({ src: x.currentSrc, t: x.currentTime, d: x.duration })));
  }
  const links = await page.locator('a').evaluateAll(as => as.map(a => a.getAttribute('href')));
  log('links', links);
};
