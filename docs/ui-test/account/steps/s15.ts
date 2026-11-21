// @ts-nocheck
export default async ({ page, shot, log }) => {
  const row = page.getByText('uitest fake').first();
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  const btns = page.locator('button:visible');
  let target = null, best = 1e9;
  for (let i = 0; i < await btns.count(); i++) { const t = (await btns.nth(i).innerText()).trim(); const b = await btns.nth(i).boundingBox(); if (b && b.x > 1100 && Math.abs(b.y - box.y) < best) { best = Math.abs(b.y - box.y); target = btns.nth(i); } }
  log('target', await target.getAttribute('aria-label'), await target.innerText());
  await target.click();
  await page.waitForTimeout(500);
  await shot('key-menu');
  log(await page.locator('[role=menu]').innerText().catch(() => 'no role=menu'));
};
