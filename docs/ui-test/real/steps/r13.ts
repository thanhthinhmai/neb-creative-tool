// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Default · OpenAI · gpt-image-2.5-sunburst').click(); await page.waitForTimeout(800);
  await shot('soc-image-picker');
  log((await page.locator('[role=listbox]').first().innerText().catch(() => 'no popup')).slice(0, 2500));
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.getByText(/Default · Omni 1.2 Flash/).first().click(); await page.waitForTimeout(800);
  log('VIDEO:', (await page.locator('[role=listbox]').first().innerText().catch(() => 'no listbox')).slice(0, 3000));
  await shot('soc-video-picker');
  await page.keyboard.press('Escape');
};
