// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const sect = async () => (await page.locator('main').innerText()).replace(/\s+/g,' ').match(/OpenAI API.{0,160}/)?.[0];
  await page.locator('button[aria-label="More for Key ••••dc42"]').click();
  log(await page.getByRole('menu').innerText());
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const d = page.getByRole('dialog'); await d.waitFor();
  log('DIALOG', (await d.innerText()).replace(/\s+/g,' '), 'value=', await d.getByRole('textbox').inputValue());
  await d.getByRole('textbox').fill('UI test key');
  await s('B-key-rename');
  await d.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2000);
  log('toast/after', await sect());
  await s('B-key-renamed');
  const btn = page.locator('button[aria-label^="More for UI test key"]');
  log('renamed menu btn', await btn.count());
  await btn.first().click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await d.waitFor();
  log('value=', await d.getByRole('textbox').inputValue());
  await d.getByRole('textbox').fill('');
  await d.getByRole('textbox').press('Enter');
  await page.waitForTimeout(2000);
  log('cleared', await sect());
  log('toasts', await page.locator('[aria-live="polite"]').innerText());
  await s('B-key-cleared');
};
