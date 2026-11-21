// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/static/463c9b9c-2685-476d-be55-f1e38ad0c397'); await page.waitForTimeout(3500);
  await s('L-static-editor');
  const menus = page.getByRole('button', { name: /More|⋯/ });
  log('menus', await menus.count());
  await menus.first().click(); await page.waitForTimeout(400);
  log(await page.getByRole('menu').innerText());
  await s('L-static-menu');
};
