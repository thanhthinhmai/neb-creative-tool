// @ts-nocheck
// Screenshots of this window sometimes hang on the first try (no new frame); a warm-up try fixes it.
export const snapper = (page, shot) => async (name) => {
  try { await page.screenshot({ timeout: 4000 }); } catch {}
  return shot(name);
};
