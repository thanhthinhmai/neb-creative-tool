// @ts-nocheck
import { login } from './login';
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create'); await login(page);
  await page.goto('http://127.0.0.1:3211/create'); await page.waitForTimeout(2500);
  await shot('C-create');
  log((await page.locator('main').innerText()).slice(0, 1500));
  log(await page.locator('main input[type=file]').evaluateAll(x => x.map(e => e.getAttribute('accept'))));
};
