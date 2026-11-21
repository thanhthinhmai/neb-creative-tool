// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Default · OpenAI · gpt-image-2.5-sunburst').click(); await page.waitForTimeout(800);
  await page.locator('[role=listbox]').getByText('Google Flow · Nano Banana Pro').click(); await page.waitForTimeout(1500);
  await page.getByText(/Default · Omni 1.2 Flash/).first().click(); await page.waitForTimeout(800);
  await page.locator('[role=listbox]').getByText('Google Flow · Omni 1.2 Flash', { exact: true }).click(); await page.waitForTimeout(2000);
  const t = await page.locator('main').innerText();
  log(t.slice(t.indexOf('Image model'), t.indexOf('← Back')));
  await shot('soc-estimate');
};
