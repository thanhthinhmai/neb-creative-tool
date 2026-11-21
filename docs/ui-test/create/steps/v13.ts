// @ts-nocheck
export default async ({ page, shot, log }) => {
  const els = await page.locator('a, button').filter({ hasText: /Export MP4/ }).evaluateAll(e => e.map(x => [x.tagName, x.getAttribute('href'), x.getAttribute('download'), x.textContent]));
  log(els);
  const dl = page.waitForEvent('download', { timeout: 15000 }).catch(e => 'no download event: ' + e.message.slice(0, 80));
  await page.locator('a, button').filter({ hasText: /Export MP4/ }).first().click();
  const d = await dl;
  log('download', typeof d === 'string' ? d : [d.suggestedFilename(), d.url()]);
  if (typeof d !== 'string') { await d.saveAs('C:/Users/APC/AppData/Local/Temp/ct-media/export1.mp4').catch(e => log('save', e.message)); }
  await page.waitForTimeout(2000);
  await shot('export-click2');
};
