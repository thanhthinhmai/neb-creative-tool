// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Shot 1', { exact: true }).last().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(1000);
  await shot('v-frame-card');
  const t = await page.locator('main').innerText();
  log(t.match(/Auto-fix[^\n]*/g));
};
