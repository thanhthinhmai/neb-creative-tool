// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.goto('http://127.0.0.1:3211/create?project=f5f7049b-fec1-4041-a22b-8ed023e919e7'); await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForTimeout(3000);
  await shot('v-analysing');
  log((await page.locator('main').innerText()).slice(0, 600));
  await page.getByText(/shots kept/).waitFor({ timeout: 180000 }).catch(() => {});
  await shot('v-shotplan');
  log('----', (await page.locator('main').innerText()).slice(0, 3000));
};
