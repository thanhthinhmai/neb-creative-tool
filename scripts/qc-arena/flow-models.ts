// The models Flow's own menu offers right now, per mode (Image / Video), on one account — free, reads the page only.
//   npx tsx --env-file=.env.local scripts/qc-arena/flow-models.ts <account>
import { attach, type BrowserAccount } from '../../lib/browser/chrome';
(async () => {
  const account = (process.argv[2] ?? 'flow-2') as BrowserAccount;
  const { browser, context } = await attach(account);
  const page = context.pages().find((p) => p.url().includes('/project/'));
  if (!page) throw new Error('no Flow project tab open');
  const pop = page.locator('.cdk-overlay-container');
  for (const mode of ['Video', 'Image']) {
    // A fresh page per mode: after Escape the settings popup did not open again for the second mode.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.ProseMirror[contenteditable=true]').first().waitFor({ timeout: 30_000 });
    await page.locator('button[aria-label="Settings trigger"]:visible').first().click();
    await pop.locator('button[aria-label="Select model family"]').waitFor({ timeout: 8000 });
    await pop.locator('[role=radio]').filter({ hasText: new RegExp(`${mode}\\s*$`) }).first().click().catch(() => {});
    await page.waitForTimeout(500);
    await pop.locator('button[aria-label="Select model family"]').click();
    await page.waitForTimeout(800);
    const items = (await page.locator('[role=menuitem]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    console.log(`${mode}:`);
    for (const i of items) console.log(`  - ${i}`);
    await page.keyboard.press('Escape');
  }
  await browser.close();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
