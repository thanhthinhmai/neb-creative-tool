// @ts-nocheck
async function quote(page, log, shot, label) {
  await page.goto('http://127.0.0.1:3211/vsl'); await page.waitForTimeout(2500);
  await page.locator('textarea').first().fill('This bottle keeps water cold all day. Grab yours now.');
  await page.getByRole('button', { name: /Visual brief/ }).first().click(); await page.waitForTimeout(1500);
  const t0 = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  log(label, 'models:', t0.match(/Image model.{0,190}/)?.[0]);
  await page.getByRole('button', { name: /Create VSL/ }).click();
  await page.getByText(/Estimated vendor cost|Review allowances/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const all = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  log(label, all.match(/(Estimated vendor cost|Review allowances).{0,420}/)?.[0]);
  await shot('C-vsl-quote');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
}
async function setDefault(page, label, value) {
  await page.goto('http://127.0.0.1:3211/settings?tab=general'); await page.waitForTimeout(2000);
  await page.locator(`main select[aria-label="${label}"]`).selectOption(value); await page.waitForTimeout(1500);
}
export default async ({ page, shot, log }) => {
  await quote(page, log, shot, 'OPENAI+FAL:');
  await setDefault(page, 'Images (default)', 'fal');
  await quote(page, log, shot, 'FAL+FAL:');
  await setDefault(page, 'Video clips (default)', 'grokweb');
  await quote(page, log, shot, 'FAL+GROKWEB:');
  await setDefault(page, 'Video clips (default)', 'fal');
  await setDefault(page, 'Images (default)', 'openai');
};
