// @ts-nocheck
export default async ({ page, shot, log }) => {
  log('nums', await page.locator('main input[type=number], main input[inputmode], main select').evaluateAll(s => s.map(x => { const l = x.closest('label, div')?.innerText?.split('\n')[0]; return (x.getAttribute('aria-label')||l) + '=' + x.value; })));
  await page.getByText('Limits', { exact: true }).scrollIntoViewIfNeeded(); await shot('qc-limits');
};
