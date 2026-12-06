/**
 * Checks for caption chunks and their ASS (lib/domain/captions.ts captionChunks,
 * lib/render/captions.ts buildAss): one word at a time stays as before; a copied
 * reference style groups, builds, places and times its captions.
 *   npx tsx scripts/verify-captions.ts
 */
import assert from 'node:assert/strict';
import { CAPTION_PRESETS, captionChunks, captionLayout } from '../lib/domain/captions';
import { buildAss } from '../lib/render/captions';
import { captionStyleFromLook, matchCaption, type CaptionLook } from '../lib/social/captionLook';

const w = (word: string, start: number, end: number) => ({ word, start, end });
const words = [w('Thankfully', 0.1, 0.6), w('there', 0.65, 0.8), w('were', 0.82, 0.95), w('detailed', 1.0, 1.4), w('instructions.', 1.45, 2.0), w('And', 3.0, 3.1), w('lots', 3.15, 3.4)];
const base = CAPTION_PRESETS[0].style;

// The classic: one event per word, at its own times.
const one = captionChunks(words, base);
assert.equal(one.length, words.length);
assert.deepEqual(one[0], { start: 0.1, end: 0.6, words: ['Thankfully'] });

// Three a time, broken at the sentence end and the pause; held to the next caption.
const three = captionChunks(words, { wordsPerCaption: 3 });
assert.deepEqual(three.map((c) => c.words.join(' ')), ['Thankfully there were', 'detailed instructions.', 'And lots']);
assert.equal(three[0].end, 1.0, 'held until the next caption shows');
assert.ok(Math.abs(three[1].end - 2.15) < 1e-9, 'a beat after its last word when a pause follows');

// Build: each word adds to its caption.
const build = captionChunks(words, { wordsPerCaption: 3, build: true });
assert.deepEqual(build.slice(0, 3).map((c) => c.words.join(' ')), ['Thankfully', 'Thankfully there', 'Thankfully there were']);
for (let i = 0; i + 1 < build.length; i++) assert.ok(build[i].end <= build[i + 1].start + 1e-9, 'never two at once');

// Lead: shown before the word.
const lead = captionChunks(words, { wordsPerCaption: 3, leadS: 0.1 });
assert.ok(Math.abs(lead[0].start - 0.0) < 1e-9);

// The layout fields survive the editor's check; out-of-range ones are dropped.
assert.deepEqual(captionLayout({ wordsPerCaption: 3.2, build: true, y: 0.8, height: 0.03, leadS: 0.1, inMs: 90 }), { wordsPerCaption: 3, build: true, y: 0.8, height: 0.03, leadS: 0.1, inMs: 90 });
assert.deepEqual(captionLayout({ wordsPerCaption: 40, y: 2, inMs: -1 }), {});

// ASS: placed at the measured line, sized by the capital height, popping in the measured time.
const style = { ...base, wordsPerCaption: 3, build: true, y: 0.8, height: 0.03, inMs: 90 };
const ass = buildAss({ style, words, width: 1080, height: 1920 });
assert.ok(ass.includes(String.raw`\an5\pos(540,1536)`), 'placed at the measured line');
assert.ok(ass.includes(String.raw`\fs82`), 'sized by the capital height (0.03 × 1920 / 0.7)');
assert.ok(ass.includes(String.raw`}Thankfully {\fscx112\fscy112\t(0,90,\fscx100\fscy100)}there`), 'only the new word pops');
// The classic stays the classic.
const classic = buildAss({ style: base, words, width: 1080, height: 1920 });
assert.ok(classic.includes(String.raw`Cap,,0,0,0,,{\fscx112\fscy112\t(0,120,\fscx100\fscy100)}Thankfully`), 'the classic pop');
assert.ok(!classic.includes(String.raw`\pos(`), 'the classic is not placed');

// soft-shadow: regular weight, shadow on.
const soft = buildAss({ style: { ...base, treatment: 'soft-shadow', fill: '#FFFFFF', outline: 'transparent' }, words, width: 1080, height: 1920 });
assert.match(soft.split('\n').find((l) => l.startsWith('Style: Cap'))!, /,0,0,0,0,100,100,0,0,1,1,3,2,/);

// A measured look → style.
const look: CaptionLook = { captions: 20, wordsPerCaption: 4, buildShare: 0.1, leadS: -0.08, holdS: 1.2, y: 0.81, height: 0.025, upperShare: 0, look: { textColour: '#FEFCF8' }, animation: 'none', inMs: null, entrances: { cut: 3 } };
const s1 = captionStyleFromLook(look);
assert.equal(s1.treatment, 'soft-shadow');
assert.equal(s1.build, false);
assert.equal(s1.case, 'original');
const s2 = captionStyleFromLook({ ...look, upperShare: 0.9, buildShare: 0.7, look: { textColour: '#000000', textPlate: '#FFFFFF' }, animation: 'word-pop', inMs: 100 });
assert.equal(s2.treatment, 'white-box');
assert.equal(s2.background, '#FFFFFF');
assert.equal(s2.case, 'upper');
assert.equal(s2.build, true);
assert.equal(s2.inMs, 100);
const s3 = captionStyleFromLook({ ...look, look: { textColour: '#FFD400', textOutline: '#000000' } });
assert.equal(s3.treatment, 'yellow-stroke');

// Matching a caption's letters to the words said (OCR drops spaces).
const said = [w('if', 0, 0.1), w("you're", 0.1, 0.3), w('looking', 0.3, 0.6), w('for', 0.6, 0.7), w('the', 0.7, 0.8)];
assert.deepEqual(matchCaption('IFYOURELOOKING', said, 0), { count: 3, first: 0, last: 0.3 });
assert.equal(matchCaption('NOTHINGLIKEIT', said, 0), null);

console.log('verify-captions: all checks passed');
