// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/accounts?tab=keys'); await page.waitForTimeout(2500);
  const sel = page.locator('main select').first();
  log('options', await sel.evaluate(e => [...e.options].map(o => o.textContent)));
  await sel.selectOption({ label: /UI fake proxy renamed/.source ? (await sel.evaluate(e => [...e.options].map(o => o.textContent).find(t => t.includes('UI fake proxy')))) : '' });
  await page.waitForTimeout(2500);
  log((await page.locator('main').innerText()).replace(/\s+/g,' ').match(/OpenAI API.{0,250}/)?.[0]);
  log('toasts', await page.locator('[aria-live="polite"]').innerText());
  await s('B-key-proxy');
  await page.goto('http://127.0.0.1:3211/settings?tab=proxies'); await page.waitForTimeout(2500);
  log('PROXIES', (await page.locator('main').innerText()).replace(/\s+/g,' ').slice(400, 900));
  await s('B-proxy-usedby');
};
