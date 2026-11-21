// @ts-nocheck
export default async ({ page, shot, log }) => {
  const sel = () => page.locator('main select').nth(4);
  log(await sel().getAttribute('aria-label'));
  await sel().selectOption('claude-sonnet-5-5');
  await page.waitForTimeout(1200);
  await shot('general-changed');
  log('toasts', await page.locator('body').innerText().then(t => t.slice(-200)));
  await page.reload();
  await page.waitForTimeout(3000);
  log('after reload', await sel().inputValue());
  await shot('general-reloaded');
  // the reset link
  log(await page.locator('main').innerText().then(t => { const i = t.indexOf('Claude model · video'); return t.slice(i, i + 300); }));
};
