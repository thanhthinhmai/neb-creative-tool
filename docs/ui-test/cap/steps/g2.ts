// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3210/settings?tab=general'); await page.waitForTimeout(3500);
  const sel = page.getByText('Video clips (default)', { exact: true }).locator('xpath=following::select[1]');
  await sel.selectOption({ label: process.env.OPT }); await page.waitForTimeout(2000);
  log('video default now', await sel.inputValue());
};
