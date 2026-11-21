// @ts-nocheck
import { snapper } from './_snap';
import { login } from './login';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByPlaceholder(/So the team knows/).fill('UI Reviewer');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.waitForTimeout(2000);
  await s('L-share-approved');
  log((await page.locator('body').innerText()).replace(/\s+/g,' ').slice(0, 500));
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(1500);
  log('url after goto videos', page.url());
  await login(page);
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(2000);
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle renamed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  log('CARD', (await card.innerText()).replace(/\s+/g, ' '));
  await card.scrollIntoViewIfNeeded(); await s('L-card-reviewed');
};
