// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await s('L-static-after');
  const b = page.locator('button[aria-haspopup="menu"]');
  log('menu buttons', await b.count(), await b.evaluateAll(x => x.map(e => e.getAttribute('aria-label'))));
  await b.first().click(); await page.waitForTimeout(400);
  log(await page.getByRole('menu').innerText());
  await s('L-static-menu');
};
