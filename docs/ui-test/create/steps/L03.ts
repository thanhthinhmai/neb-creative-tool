// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const cards = async () => (await page.locator('main').innerText()).replace(/\s+/g,' ').slice(300, 1100);
  await page.getByRole('tab', { name: /^All/ }).first().click();
  await page.waitForURL((u) => !u.search.includes('kind='), { timeout: 10000 });
  log('ALL url', page.url());
  const search = page.getByPlaceholder(/Search by name/);
  await search.fill('water'); await page.waitForURL(/q=water/, { timeout: 10000 }); await page.waitForTimeout(800);
  log('SEARCH water:', page.url(), await cards()); await s('L-search-water');
  await search.fill(''); await page.waitForURL((u) => !u.search.includes('q='), { timeout: 10000 });
  await page.getByText('Failed', { exact: true }).first().click(); await page.waitForURL(/status=failed/); await page.waitForTimeout(800);
  log('FAILED:', await cards()); await s('L-failed');
  await page.getByText('Any status', { exact: true }).first().click(); await page.waitForURL((u) => !u.search.includes('status='));
  await page.locator('select').nth(1).selectOption({ label: 'Name A–Z' }).catch(e => log('sort select fail', e.message));
  await page.waitForTimeout(1500); log('SORT url', page.url(), await cards());
  await page.getByLabel('Only mine').check(); await page.waitForTimeout(1500); log('MINE', page.url(), await cards());
  await page.getByLabel('Only mine').uncheck(); await page.waitForTimeout(1500);
};
