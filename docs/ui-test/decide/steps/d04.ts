// @ts-nocheck
// A: the upload in Videos — kind, Open link, tab, Only mine; and not in /vsl Runs.
export default async ({ page, shot, log }) => {
  const txt = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
  const card = page.locator('main').getByText('UI test decide edit').first();
  log('tabs:', (await txt()).match(/All\s?\d+.*?Edit video\s?\d+/)?.[0]);
  const open = page.locator('main a', { hasText: 'Open in Edit video' });
  log('open links:', await open.evaluateAll((a) => a.map((x) => x.getAttribute('href'))));
  log('title href:', await page.locator('main a', { hasText: 'UI test decide edit' }).first().getAttribute('href'));
  await card.scrollIntoViewIfNeeded();
  await shot('videos-all');
  // ⋯ menu of the edit card
  const cardEl = page.locator('main a', { hasText: 'UI test decide edit' }).first().locator('xpath=ancestor::*[.//button[@aria-label="More"]][1]');
  await cardEl.locator('button[aria-label="More"]').click(); await page.waitForTimeout(500);
  log('menu:', (await page.getByRole('menu').innerText()).replace(/\s+/g, ' | '));
  await shot('edit-card-menu');
  await page.keyboard.press('Escape');
  await page.goto('http://127.0.0.1:3210/videos?kind=edit'); await page.waitForTimeout(2000);
  log('edit tab:', (await txt()).slice(0, 600));
  await shot('videos-edit-tab');
  await page.goto('http://127.0.0.1:3210/videos?mine=1'); await page.waitForTimeout(2000);
  log('only mine:', (await txt()).slice(250, 900));
  await shot('videos-mine');
  await page.goto('http://127.0.0.1:3210/videos?kind=edit'); await page.waitForTimeout(1500);
  await open.first().click(); await page.waitForTimeout(2500);
  log('opened:', page.url());
  await page.goto('http://127.0.0.1:3210/vsl'); await page.waitForTimeout(3000);
  const t = await txt();
  log('vsl has edit:', t.includes('UI test decide edit'), '|', t.match(/Runs\s?\d+.{0,200}/)?.[0]);
  await shot('vsl');
};
