// @ts-nocheck
import { snapper } from './_snap';
export default async ({ page, shot, log }) => {
  const s = snapper(page, shot);
  await page.goto('http://127.0.0.1:3211/videos'); await page.waitForTimeout(1000);
  const [popup] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 8000 }).catch(() => null),
    page.getByRole('link', { name: 'API docs' }).click(),
  ]);
  const p = popup ?? page;
  await p.waitForTimeout(5000);
  log('docs page', p.url(), 'popup?', Boolean(popup));
  await s('L-docs', p).catch(e => log('shot fail', e.message));
  log((await p.locator('body').innerText()).slice(0, 800));
  if (popup) await popup.close();
};
