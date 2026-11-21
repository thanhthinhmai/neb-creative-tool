// @ts-nocheck
export default async ({ page, shot, log }) => {
  const sel = page.locator('select').filter({ hasText: 'Haiku' });
  if (await sel.count()) { log('model was', await sel.inputValue()); await sel.selectOption({ label: 'Claude Haiku 5.5' }); }
  await page.locator('textarea').fill('UI test: give me one short headline (max 6 words) for a stainless steel water bottle.');
  await page.getByRole('button', { name: 'Send' }).click();
  const t0 = Date.now(); let seen = [];
  for (let i = 0; i < 90; i++) {
    await page.waitForTimeout(1000);
    const t = await page.locator('main').innerText();
    const tail = t.slice(t.indexOf('UI test: give me')).replace(/\s+/g, ' ').slice(0, 300);
    if (seen[seen.length - 1] !== tail) { seen.push(tail); log(((Date.now() - t0) / 1000).toFixed(0) + 's', tail); }
    if (i === 4) await shot('cw-streaming');
    if (seen.length > 3 && i > 10 && seen[seen.length-1] === tail && !/Stop|Thinking|…$/.test(tail)) break;
  }
  await shot('cw-answer');
};
