// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=qc'); await page.waitForTimeout(3500);
  const input = (l) => page.getByText(l, { exact: true }).locator('xpath=ancestor::*[.//input][1]').locator('input');
  await input('Tries per frame or clip').fill(process.env.TRIES);
  await input('Flow credits per run').fill(process.env.CAP);
  await page.getByRole('button', { name: 'Save limits' }).click(); await page.waitForTimeout(1500);
  log((await page.locator('[data-sonner-toast]').allInnerTexts()).join('|'));
};
