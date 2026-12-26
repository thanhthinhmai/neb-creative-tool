/**
 * The frame instruction of a template shot: a fixed recreate-this-photo
 * preamble around the reference frame's framing and a short description of the
 * product as this shot shows it.
 *
 * Short on purpose, and the images named: image 1 is the photograph to
 * recreate, image 2 only the product's design. Told "the product photo"
 * without naming it — and handed the whole product description — the model
 * took image 2's close framing too and the hanging jersey filled the frame.
 */
/**
 * The set is copied from the reference — and with it, once, the reference
 * team's logos: Astros "H" banners and an Astros jersey behind a Texas
 * Longhorns jersey. Kept: the set; its team branding becomes OUR product's
 * (the user: the banners should carry the Longhorns logo, not go blank).
 */
export const BRAND_FREE_SET =
  "Keep the set, but every logo, letter, team name or emblem of the brand or team of the product in image 1 that appears in the set (on banners, signs, props) becomes the matching logo of OUR product's team or brand as image 2 shows it, at the same size and place; other garments in the background carry no logos. Nothing of the product in image 1's brand may remain anywhere in the picture. ";

/** What becomes our product, and its state in this one frame (lit or not, open or closed): swap alone goes to both frames of a shot. */
export const withState = (swap: string, state?: string | null): string => (state?.trim() ? `${swap.trim()} In this picture: ${state.trim()}` : swap);

/**
 * `set`: a new set for this product, in place of image 1's (the user's call: "change
 * the background to suit the product"). The composition, camera, light direction,
 * hands and the product's size stay image 1's; only the backdrop and props change.
 */
export function templateFrameInstruction(view: string, framing?: string | null, set?: string | null): string {
  const newSet = set?.trim();
  return (
    'Image 1 is a real photograph. Recreate image 1 exactly — same camera position, lens, framing and crop, ' +
    (newSet ? 'same direction and softness of light, the background laid out the same way (rail, shelf, depth, blur) but restyled as described below, ' : 'same lighting, same background and props, ') +
    'the same hands and arms in the same places — and above all the product must have exactly the same size and position in the frame, the same shape and ' +
    'proportions and the same natural fabric drape, folds and creases as in image 1. ' +
    (framing ? `Framing to keep exactly as in image 1: ${framing} ` : '') +
    'Image 2 only shows the design of our product; ignore its framing, size and background. ' +
    `${newSet ? 'Change' : 'Only change'} the product in image 1 into the product of image 2: ${view} ` +
    (newSet
      ? `New set, replacing image 1's background and props: ${newSet} Nothing of image 1's old set decorations remains, and no logos, letters or signs with words anywhere in the set. `
      : BRAND_FREE_SET) +
    'It must look like a real photograph of a real full-size product, not an illustration. No on-screen text, captions or watermarks.'
  );
}
