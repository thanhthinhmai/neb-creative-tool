// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const txt = async () => (await page.locator('main').innerText()).replace(/\s+/g,' ').slice(250, 1300);
  await page.getByPlaceholder(/user:pass@host:port/).fill('http://u:p@10.255.255.1:8080');
  await page.getByPlaceholder(/Name \(optional\)/).fill('UI fake proxy');
  await page.getByRole('button', { name: 'Add and test' }).click();
  for (let i = 0; i < 25; i++) { await page.waitForTimeout(1000); const t = await txt(); if (/UI fake proxy/.test(t) && !/Testing/.test(t)) break; }
  log('ADDED', await txt());
  await s('B-proxy-added');
  await page.locator('button[aria-label="More for UI fake proxy"]').click();
  log(await page.getByRole('menu').innerText());
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const d = page.getByRole('dialog'); await d.waitFor();
  log('EDIT', (await d.innerText()).replace(/\s+/g,' '));
  await d.getByLabel('Name').fill('UI fake proxy renamed');
  await s('B-proxy-edit');
  await d.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2500);
  log('RENAMED', await txt());
  await page.locator('button[aria-label="More for UI fake proxy renamed"]').click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await d.waitFor();
  await d.getByLabel('New address').fill('http://u:p@10.255.255.2:3128');
  await d.getByLabel('New address').press('Enter');
  for (let i = 0; i < 25; i++) { await page.waitForTimeout(1000); const t = await txt(); if (/10\.255\.255\.2/.test(t) && !/Testing/.test(t)) break; }
  log('READDRESSED', await txt());
  await s('B-proxy-readdressed');
};
