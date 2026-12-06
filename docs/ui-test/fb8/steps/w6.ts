// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Default · Omni 1.2 Flash (Google Flow)').first().click();
  await page.waitForTimeout(800);
  const opts = await page.locator('[role=option], [role=listbox] li, li').allInnerTexts();
  log('video options with ours: ' + opts.filter((o) => /Gemini|Flow API/.test(o)).map((o) => o.replace(/\s+/g, ' ').slice(0, 140)).join(' || '));
  await page.getByText(/Gemini API · veo/).first().scrollIntoViewIfNeeded().catch(() => {});
  await shot('w6-video-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '← Back' }).click();
  await page.waitForTimeout(800);
  const summary = async () => (await page.locator('dl').last().innerText()).replace(/\s+/g, ' ');
  const cap = page.getByRole('radio', { name: 'Captions following the voice' });
  await page.locator('div[title="No AI voice"]').click();
  await page.waitForTimeout(300);
  log('None card → captions disabled: ' + (await cap.isDisabled()) + ' | onscreen checked: ' + (await page.getByRole('radio', { name: "The reference's on-screen text" }).getAttribute('aria-checked')) + ' | ' + (await summary()));
  await shot('w6-none-again');
};
