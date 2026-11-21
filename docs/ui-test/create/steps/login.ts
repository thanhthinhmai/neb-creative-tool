// @ts-nocheck
export async function login(page) {
  if (page.url().includes('/login')) {
    const inputs = page.locator('input');
    await inputs.nth(0).fill('uitest'); await inputs.nth(1).fill('uitest-pass-123');
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  }
}
