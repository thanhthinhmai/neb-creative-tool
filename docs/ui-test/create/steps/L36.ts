// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.getByRole('button', { name: 'Add proxy' }).click(); await page.waitForTimeout(800);
  await s('B-proxy-add-form');
  log(await page.locator('main input, main textarea, main button, [role=dialog] input, [role=dialog] textarea, [role=dialog] button').evaluateAll(x => x.map(e => e.tagName + ':' + (e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 60)).join('\n')));
};
