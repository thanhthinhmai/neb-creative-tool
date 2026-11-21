// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.getByText(/Default · fal · fal-ai/).first().click(); await page.waitForTimeout(800);
  const pop = page.locator('[role=listbox]').first();
  log((await pop.innerText().catch(() => 'no listbox')).slice(0, 3000));
  await shot('C-video-picker');
};
