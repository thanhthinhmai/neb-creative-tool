// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/runs/ef2a11c6-df82-4cdf-a03a-42ea7ec86251'); await page.waitForTimeout(2000);
  await page.getByRole('button', { name: /Save as template/ }).first().click();
  const dlg = page.getByRole('dialog'); await dlg.waitFor();
  await s('L-save-template-dialog');
  log(await dlg.innerText());
};
