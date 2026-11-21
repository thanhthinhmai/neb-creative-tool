// @ts-nocheck
export default async ({ page, shot, log }) => {
  const d = page.locator('[role=dialog]');
  await d.getByText('Grok video (xAI)').click();
  await page.waitForTimeout(700);
  await shot('new-key-xai');
  log(await d.innerText());
  log(await d.locator('input, textarea, select').evaluateAll(els => els.map(e => `${e.tagName} ${e.type} ${e.name} ${e.placeholder}`)));
};
