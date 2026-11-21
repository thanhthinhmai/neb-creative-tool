// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/templates?tab=image'); await page.waitForTimeout(2500);
  await page.locator('main button[aria-label="More"]').click();
  log(await page.getByRole('menu').innerText());
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const d = page.getByRole('dialog'); await d.waitFor();
  log('EDIT', await d.innerText()); await s('L-template-edit');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await page.locator('main button[aria-label="More"]').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.waitForTimeout(800);
  if (await page.getByRole('dialog').count()) { log('CONFIRM', await page.getByRole('dialog').innerText()); await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).click(); }
  await page.waitForTimeout(2000);
  await s('L-template-deleted');
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').slice(150, 500));
};
