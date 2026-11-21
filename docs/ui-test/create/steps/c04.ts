// @ts-nocheck
export default async ({ page, shot, log }) => {
  await page.getByText('Default · OpenAI · gpt-image-2.5-sunburst').click(); await page.waitForTimeout(800);
  await shot('C-image-picker');
  log((await page.locator('[role=listbox], [role=menu], [role=dialog]').first().innerText().catch(() => 'no popup')).slice(0, 2500));
};
