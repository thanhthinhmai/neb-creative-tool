// @ts-nocheck
export default async ({ page, shot, log }) => {
  const summary = async () => (await page.locator('dl').last().innerText()).replace(/\s+/g, ' ');
  const capBtn = page.getByRole('radio', { name: 'Captions following the voice' });
  log('captions disabled at start: ' + (await capBtn.isDisabled()));
  await page.getByText('Zara · UGC').first().click();
  await page.waitForTimeout(300);
  log('after Zara → captions disabled: ' + (await capBtn.isDisabled()) + ' | ' + (await summary()));
  await capBtn.click();
  await page.waitForTimeout(300);
  log('captions picked → ' + (await summary()));
  await shot('w5-zara-captions');
  await page.getByText('no AI voice').first().click();
  await page.waitForTimeout(300);
  log('back to None → captions disabled: ' + (await capBtn.isDisabled()) + ' | ' + (await summary()));
  await shot('w5-none-again');
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.waitForTimeout(1500);
  const sel = page.locator('select');
  const n = await sel.count();
  for (let i = 0; i < n; i++) {
    const opts = await sel.nth(i).locator('option').allInnerTexts();
    const ours = opts.filter((o) => /Gemini|Flow API/.test(o));
    if (ours.length) log(`select ${i}: ` + ours.join(' | '));
  }
  const txt = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log('step5 mentions: Gemini=' + /Gemini API/.test(txt) + ' FlowAPI=' + /Google Flow API/.test(txt));
  await shot('w5-step5');
};
