// @ts-nocheck
export default async ({ page, shot, log }) => {
  const sel = (title) => page.getByText(title, { exact: true }).locator('xpath=following::select[1]');
  for (const [title, opt] of [['Video clips (default)', 'fal'], ['Planner, analysis, QC', 'Claude API only'], ['Claude model · video', 'Claude Haiku 5.5']]) {
    await sel(title).selectOption({ label: opt });
    await page.waitForTimeout(2000);
    log(title, '->', opt, (await page.locator('[data-sonner-toast]').allInnerTexts()).join('|'));
  }
  await page.reload(); await page.waitForTimeout(3500);
  log((await page.locator('main').innerText()).slice(0, 2600));
  await shot('g1-general');
};
