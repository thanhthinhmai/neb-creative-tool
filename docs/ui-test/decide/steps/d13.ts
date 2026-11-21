// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 400); await page.waitForTimeout(500);
  const cardEl = page.locator('main a', { hasText: 'Vice City Jersey' }).first().locator('xpath=ancestor::*[.//button[@aria-label="More"]][1]');
  await cardEl.locator('button[aria-label="More"]').click(); await page.waitForTimeout(600);
  await page.getByRole('menu').scrollIntoViewIfNeeded();
  await page.getByRole('menu').screenshot({ path: 'docs/ui-test/decide/shots/024-tpl-menu-vice-close.png' });
  await page.keyboard.press('Escape');
  // the Social project page header too
  await page.goto('http://127.0.0.1:3210/social/bf090065-dc42-49e6-aa72-a58cc5fd6848'); await page.waitForTimeout(3000);
  const btn = page.locator('main button', { hasText: 'Save as template' }).first();
  log('social page button disabled:', await btn.isDisabled().catch(() => 'none'), '| title:', await btn.locator('xpath=..').getAttribute('title').catch(() => null));
  await shot('tpl-social-vice');
};
