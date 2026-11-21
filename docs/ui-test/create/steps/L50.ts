// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/vsl'); await page.waitForTimeout(2500);
  log('active sidebar', await page.locator('aside a[aria-current="page"], nav a[aria-current="page"]').allInnerTexts());
  await s('C-vsl-sidebar');
  await page.locator('main a[href^="/edit-video/"]').first().count();
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2000);
  const href = await page.locator('main a[href^="/edit-video/"]').first().getAttribute('href');
  await page.goto('http://127.0.0.1:3211' + href); await page.waitForTimeout(4000);
  await s('C-editvideo-chat');
  log('placeholders', await page.locator('textarea, input[type=text]').evaluateAll(x => x.map(e => e.getAttribute('placeholder'))));
  log((await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 1500));
};
