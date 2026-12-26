/**
 * What to look at on a product, by its type. The plan's "must" list and the frame and clip
 * checks were written on jerseys; this says what counts on everything else. One text for all
 * of them, so the plan and the checks look for the same things.
 *
 * Claude reads the type from the product photos: nothing to pick, nothing stored.
 */
const PARTS = `  clothing      cut, sleeves, collar, fabric, lettering, numbers, patches
  shoes         sole and its pattern, laces and eyelets, side logo, tongue,
                toe shape, left shoe against right shoe
  bags          straps and handles, zips, clasps, pockets, stitching, logo plate
  cosmetics,    label wording, cap or pump, bottle or jar shape, colour and
  food, drink   level of what is inside, foil and embossing
  electronics   buttons, ports, lenses, screen and what it shows, cables, lights
  jewellery,    stones and their count, clasp, chain links, dial, hands and
  watches       numerals, metal colour
  home, toys,   the number of parts, legs, handles and lids, pattern, material,
  tools         size against the hand or the room
  printed goods the artwork, its crop and every word (mugs, posters, phone cases)`;

/** For the plan (what a shot's "must" items name). */
export const PARTS_TO_NAME = `     PRODUCT TYPE. Tell from our photos what the product is and pick its product
     items from the parts a buyer of that type looks at:
${PARTS.replace(/^/gm, '     ')}
     Garment words in these instructions (sleeve, collar, patch) are examples:
     for another product, name its own parts and never invent garment ones.`;

/** For the frame and clip checks. */
export const PARTS_TO_CHECK = `PRODUCT TYPE. First tell from the PRODUCT PHOTOS what the product is, then check
the parts a buyer of that type looks at:
${PARTS}
The garment words in these rules (sleeve, patch, jersey, fabric) are examples
from clothing. On another product the same rules hold for its own parts: a
wrong, missing, extra, moved or misspelled part is as severe as a wrong number
on a jersey. A rigid product must stay rigid: a bottle, shoe sole, phone or
frame that bends, melts, stretches or changes its proportions is a defect. A
part that opens, moves or empties only when the shot asks for it. Something
the photos do not show (the underside, the inside) is not a defect.`;
