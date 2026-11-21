// @ts-nocheck
export default async ({ page, shot, log }) => {
  const opts = await page.locator('[role="option"]').allInnerTexts();
  log(opts.length, opts.map((o) => o.replace(/\s+/g, ' ')).join('\n'));
};
