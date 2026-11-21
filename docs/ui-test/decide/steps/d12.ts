// @ts-nocheck
// C: "Save as template" on a clone that does not follow its reference (Vice City Jersey, reference made 3 s longer in the copy) and on one that does (Yelich).
export default async ({ page, shot, log }) => {
  for (const name of ['Vice City Jersey', 'Yelich 22']) {
    await page.goto('http://127.0.0.1:3210/videos'); await page.waitForTimeout(2500);
    const cardEl = page.locator('main a', { hasText: name }).first().locator('xpath=ancestor::*[.//button[@aria-label="More"]][1]');
    await cardEl.locator('button[aria-label="More"]').click(); await page.waitForTimeout(500);
    const item = page.getByRole('menuitem').filter({ hasText: 'Save as template' }).first();
    log(name, 'menu item:', (await item.innerText()).replace(/\s+/g, ' '), '| disabled:', await item.isDisabled());
    await shot(`tpl-menu-${name.split(' ')[0]}`);
    await item.click({ force: true, timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(800);
    log(name, 'dialog open after click:', await page.getByRole('dialog').filter({ hasText: 'Save as template' }).count());
    await page.keyboard.press('Escape');
    // Run page header
    const href = await page.locator('main a', { hasText: name }).first().getAttribute('href');
    await page.goto('http://127.0.0.1:3210' + href); await page.waitForTimeout(3000);
    const btn = page.locator('main button', { hasText: 'Save as template' }).first();
    log(name, 'run page button disabled:', await btn.isDisabled().catch(() => 'none'), '| wrapper title:', await btn.locator('xpath=..').getAttribute('title').catch(() => null));
    await shot(`tpl-run-${name.split(' ')[0]}`);
  }
};
