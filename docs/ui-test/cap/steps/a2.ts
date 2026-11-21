// @ts-nocheck
// VAL=<value> : type into Flow credits per run, click Save limits, report toast/errors; RELOAD=1 reload after.
export default async ({ page, shot, log }) => {
  const input = () => page.getByText('Flow credits per run', { exact: true }).locator('xpath=ancestor::*[.//input][1]').locator('input');
  await input().scrollIntoViewIfNeeded();
  await input().fill(process.env.VAL);
  await page.getByRole('button', { name: 'Save limits' }).click();
  await page.waitForTimeout(1500);
  log('body toasts:', (await page.locator('[role="status"], [data-sonner-toast], [role="alert"]').allInnerTexts()).join(' | '));
  await shot('a2-save-' + process.env.VAL);
  if (process.env.RELOAD) {
    await page.reload(); await page.waitForTimeout(3500);
    await input().scrollIntoViewIfNeeded();
    log('after reload value:', await input().inputValue());
    await shot('a2-reload');
  }
};
