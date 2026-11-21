// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/edit-video'); await page.waitForTimeout(2500);
  log('list shows', (await page.locator('main').innerText()).match(/UI test edit clip.*/g));
  await page.locator('main button[aria-haspopup="menu"]').first().click();
  log(await page.getByRole('menu').innerText());
};
