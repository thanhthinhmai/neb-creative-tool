// @ts-nocheck
// C: the ⋯ menu of each ready clone — "Save as template" enabled or disabled with the reason.
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
  const more = page.locator('main button[aria-label="More"]');
  const n = await more.count();
  log('cards', n);
  for (let i = 0; i < n; i++) {
    await more.nth(i).scrollIntoViewIfNeeded();
    await more.nth(i).click(); await page.waitForTimeout(600);
    const menu = page.getByRole('menu');
    const item = menu.getByRole('menuitem').filter({ hasText: 'Save as template' });
    const c = await item.count();
    log(i, c ? `${(await item.first().innerText()).replace(/\s+/g, ' ')} | disabled=${await item.first().isDisabled()}` : 'no Save as template item: ' + (await menu.innerText()).replace(/\s+/g, ' '));
    await shot(`menu-${i}`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  }
};
