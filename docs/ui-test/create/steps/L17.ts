// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  const dlg = page.getByRole('dialog');
  const boxes = dlg.locator('input, textarea');
  log('name prefill', await boxes.nth(0).inputValue());
  await boxes.nth(0).fill('UI Test Jersey template');
  await boxes.nth(1).fill('baseball jersey on a hanger');
  await dlg.getByRole('button', { name: 'Save template' }).click();
  await page.waitForTimeout(3000);
  await s('L-template-saving');
  for (let i = 0; i < 40; i++) {
    const t = await page.locator('body').innerText();
    if (/Template "[^"]+" saved|could not be saved|Template saved|failed/i.test(t)) break;
    await page.waitForTimeout(3000);
  }
  await s('L-template-saved');
  log((await page.locator('body').innerText()).replace(/\s+/g,' ').slice(0, 600));
};
