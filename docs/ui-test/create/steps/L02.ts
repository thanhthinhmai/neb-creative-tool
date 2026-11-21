// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const cards = async () => (await page.locator('main').innerText()).replace(/\s+/g,' ').slice(0, 900);
  await page.getByRole('tab', { name: /^Social/ }).first().click(); await page.waitForURL(/kind=social/); await page.waitForLoadState('networkidle');
  log('SOCIAL:', page.url(), await cards());
  await page.getByRole('tab', { name: /^UGC/ }).first().click(); await page.waitForURL(/kind=ugc/); await page.waitForLoadState('networkidle');
  log('UGC:', await cards()); await s('L-ugc-tab');
  await page.getByRole('tab', { name: /^All/ }).first().click(); await page.waitForLoadState('networkidle');
  const search = page.getByPlaceholder(/Search by name/);
  await search.fill('water'); await page.waitForTimeout(1500); await page.waitForLoadState('networkidle');
  log('SEARCH water:', page.url(), await cards()); await s('L-search');
  await search.fill('zzznothing'); await page.waitForTimeout(1500); await page.waitForLoadState('networkidle');
  log('SEARCH none:', await cards()); await s('L-search-none');
  await search.fill(''); await page.waitForTimeout(1500);
  for (const st of ['Ready', 'Failed', 'Working', 'Needs review']) {
    await page.getByText(st, { exact: true }).first().click(); await page.waitForTimeout(1500); await page.waitForLoadState('networkidle');
    log(`STATUS ${st}:`, page.url(), await cards());
  }
  await page.getByText('Any status', { exact: true }).first().click(); await page.waitForTimeout(1000);
};
