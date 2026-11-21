// @ts-nocheck
export default async ({ page, shot, log }) => {
  const dl = page.waitForEvent('download', { timeout: 90000 }).catch(e => 'none: ' + e.message.slice(0, 60));
  await page.getByRole('button', { name: 'Export all sizes' }).click();
  await page.waitForTimeout(3000);
  await shot('st-export');
  const d = await dl;
  log('download', typeof d === 'string' ? d : d.suggestedFilename());
  if (typeof d !== 'string') await d.saveAs('C:/Users/APC/AppData/Local/Temp/ct-media/static-export.zip');
  log((await page.locator('main').innerText()).slice(0, 800));
};
