// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('uitest', { exact: true }).click();
  await page.waitForTimeout(500);
  await shot('user-menu');
  log(await page.locator('[role=menu], [role=dialog]').allInnerTexts());
};
