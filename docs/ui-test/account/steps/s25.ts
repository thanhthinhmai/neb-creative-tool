// @ts-nocheck
export default async ({ page, shot, log }) => {
  const m = page.locator('main');
  await m.locator('input').nth(0).fill('http://uitest:fakepass@203.0.113.10:8080');
  await m.locator('input').nth(1).fill('uitest fake proxy');
  await page.getByRole('button', { name: 'Add and test' }).click();
  await shot('proxy-adding');
  await page.waitForTimeout(15000);
  await shot('proxy-added');
  log(await m.innerText());
};
