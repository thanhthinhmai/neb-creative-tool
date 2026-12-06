// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(1000);
  await page.getByText('Default · Omni 1.2 Flash (Google Flow)').first().click();
  await page.waitForTimeout(800);
  const all = (await page.locator('body').innerText()).split('\n').filter((l) => /Gemini API|Google Flow API|Not configured — add/.test(l));
  log(all.join(' || '));
  const g = page.getByText(/^Gemini API · veo-3\.1-fast/).first();
  await g.scrollIntoViewIfNeeded();
  await shot('w7-menu-gemini');
  await page.keyboard.press('Escape');
};
