// @ts-nocheck
// D: the /vsl estimate's Planning line with "Planner, analysis, QC" = Claude plan only (the real setting), then = API only.
async function quote(page, log, shot, label) {
  await page.goto('http://127.0.0.1:3210/vsl'); await page.waitForTimeout(2500);
  await page.locator('textarea').first().fill('This bottle keeps water cold all day. Grab yours now.');
  await page.getByRole('button', { name: /Visual brief/ }).first().click().catch(() => {}); await page.waitForTimeout(1200);
  await page.getByRole('button', { name: /Create VSL/ }).click();
  await page.getByText(/Estimated vendor cost|Review allowances/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const all = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  log(label, all.match(/Planning.{0,80}/)?.[0], '|| total:', all.match(/Total.{0,40}/)?.[0]);
  await shot(`vsl-quote-${label}`);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
}
async function setBackend(page, value) {
  await page.goto('http://127.0.0.1:3210/settings?tab=general'); await page.waitForTimeout(2000);
  await page.locator('main select[aria-label="Planner, analysis, QC"]').selectOption(value); await page.waitForTimeout(1500);
}
export default async ({ page, shot, log }) => {
  await quote(page, log, shot, 'plan');
  await setBackend(page, 'api');
  await quote(page, log, shot, 'api');
  await setBackend(page, 'auto');
  await quote(page, log, shot, 'auto-not-signed-in');
  await setBackend(page, 'claude-code');
};
