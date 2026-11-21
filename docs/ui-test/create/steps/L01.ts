// @ts-nocheck
import { login } from './login';
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  log('title', await page.title());
  await page.goto('http://127.0.0.1:3211/videos');
  await login(page);
  if (!page.url().includes('/videos')) await page.goto('http://127.0.0.1:3211/videos');
  await page.waitForLoadState('networkidle');
  log('title', await page.title());
  await s('L-videos');
  log((await page.locator('main').innerText()).slice(0, 2500));
};
