import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { characters, runs } from '../db/schema';
import { getStyle } from '../domain/styles';
import { persistRemote } from '../storage';
import { removeLetterbox } from '../render/letterbox';
import type { ImageProvider } from '../providers';
import { REAL_PHOTO } from '../social/talent';

/** The copied shots' person (lib/social/build.ts TALENT_KEY); not imported from there, which pulls in the run builder. */
const TALENT_KEY = 'talent';

type Run = typeof runs.$inferSelect;

/**
 * One identity portrait per character, drawn once, on a plain background.
 *
 * Faces used to be kept consistent by handing each shot the PREVIOUS frame of
 * the same character. The image model edits its reference images rather than
 * merely looking at them, so it kept the whole previous shot: a close-up
 * written as "at her home desk" came back in the car from the shot before —
 * twice, the second time with an explicit instruction to ignore the location.
 *
 * A portrait has nothing to leak: no room, no car, no props, no pose. It pins
 * the face, hair and clothing and leaves every shot free to be wherever its
 * prompt says. It costs one still per character, once per run.
 *
 * The portrait is described in the ad's medium (the style's name and blurb),
 * not with the style's full frame fragment — those fragments describe settings
 * ("a lived-in room with real clutter"), which is exactly what must not be in
 * an identity reference.
 */
export async function characterPortraits(
  run: Run,
  image: ImageProvider,
  onVendorCall?: () => Promise<void>,
): Promise<Map<string, string>> {
  const rows = await db.select().from(characters).where(eq(characters.runId, run.id));
  const out = new Map<string, string>();
  const style = getStyle(run.characterStyleId);

  // Each portrait stands alone: drawn at the same time, not one after another.
  await Promise.all(rows.map(async (c) => {
    if (c.identityFrameUrl) {
      out.set(c.key, c.identityFrameUrl);
      return;
    }
    const prompt =
      `Identity reference portrait of one person. ${c.description}. ` +
      `Waist-up, facing the camera, arms down, hands empty, wearing the accessories described (sunglasses, cap…) and nothing branded. ` +
      (c.key === TALENT_KEY ? `${REAL_PHOTO} ` : 'Relaxed neutral expression. ') +
      `Plain seamless light-grey background, even soft light, nothing else in frame — ` +
      `no room, no furniture, no props, no text.` +
      (style ? ` Drawn in the ad's visual medium: ${style.name} — ${style.blurb}` : '');
    try {
      await onVendorCall?.();
      const res = await image.generate({ prompt, aspectRatio: run.aspectRatio, referenceUrls: [] });
      const url = await removeLetterbox(await persistRemote(res.imageUrl, 'jpg'));
      await db
        .update(characters)
        .set({ identityFrameUrl: url })
        .where(and(eq(characters.runId, run.id), eq(characters.key, c.key)));
      out.set(c.key, url);
    } catch {
      // No portrait is not fatal: the shot falls back to the previous frame of
      // this character, which keeps the face but may carry its setting over.
    }
  }));
  return out;
}
