// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.locator('button[aria-label="More for UI fake proxy renamed"]').click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  const d = page.getByRole('dialog'); await d.waitFor();
  log('CONFIRM', (await d.innerText()).replace(/\s+/g,' '));
  await s('B-proxy-remove-confirm');
  await d.getByRole('button', { name: /Remove/ }).click();
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(250, 700));
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys'); await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').match(/OpenAI API.{0,250}/)?.[0]);
};
