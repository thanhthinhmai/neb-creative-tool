// @ts-nocheck
export default async ({ page, shot, log }) => {
  const k = page.getByText('Keep as is (auto-fix skips this shot)');
  log('tag', await k.evaluate(e => e.outerHTML.slice(0, 300)));
  await k.click(); await page.waitForTimeout(2500);
  const box = page.locator('label').filter({ hasText: 'Keep as is' }).locator('input');
  log('checked', await box.isChecked().catch(() => 'n/a'));
  await shot('vsl-keep');
};
