// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos');
  const card = page.locator('div').filter({ has: page.getByText('UI Test Water Bottle renamed', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'More' }) }).last();
  await card.scrollIntoViewIfNeeded();
  const dl = page.waitForEvent('download', { timeout: 60000 });
  await card.getByRole('button', { name: /^Download/ }).click();
  const d = await dl;
  log('download name', d.suggestedFilename());
  const p = 'C:/Users/APC/AppData/Local/Temp/claude/b7e8ac4e236ffaaf/5b70f44a-bbd6-428c-b4e8-6c39f2f83fe3/scratchpad/' + d.suggestedFilename();
  await d.saveAs(p); log('saved', p);
  await s('L-after-download');
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Plan \(shots/ }).click();
  await page.waitForURL(/\/social\//, { timeout: 20000 }); await page.waitForTimeout(3000);
  await s('L-social-plan');
  log(page.url(), (await page.locator('main').innerText()).slice(0, 800));
};
