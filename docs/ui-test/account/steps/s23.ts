// @ts-nocheck
export default async ({ page, shot, log }) => {
  const resets = page.getByRole('button', { name: 'Reset to default' });
  log('resets', await resets.count());
  // the one under Claude model · video: the second (first is planner)
  const sel = page.locator('main select').nth(4);
  const sb = await sel.boundingBox();
  let target = null, best = 1e9;
  for (let i = 0; i < await resets.count(); i++) { const b = await resets.nth(i).boundingBox(); const d = b.y - sb.y; if (d > 0 && d < best) { best = d; target = resets.nth(i); } }
  await target.click();
  await page.waitForTimeout(1200);
  log('value', await sel.inputValue());
  await shot('general-reset');
};
