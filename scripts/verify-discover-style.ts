/**
 * Checks for the pure parts of reference discovery, creator style and the grade check:
 * lib/social/discover.ts scoreVideos / peakOf, lib/social/creatorStyle.ts compareTraits,
 * lib/social/gradeMeasure.ts gradeOfPixels / gradeNotes.
 *   npx tsx scripts/verify-discover-style.ts
 */
import assert from 'node:assert/strict';
import { peakOf, scoreVideos } from '../lib/social/discover';
import { compareTraits, type VideoTraits } from '../lib/social/creatorStyle';
import { compareGrades, gradeNotes, gradeOfPixels } from '../lib/social/gradeMeasure';

// Views against the median: 10× is an outlier, best first; no views → no score.
const v = (id: string, views: number | null) => ({ id, url: `https://x/${id}`, title: id, views, durationS: 20 });
const s = scoreVideos([v('a', 1000), v('b', 1200), v('c', 10000), v('d', 900), v('e', null)]);
assert.equal(s.medianViews, 1100);
assert.equal(s.videos[0].id, 'c');
assert.equal(s.videos[0].outlier, true);
assert.equal(s.videos.find((x) => x.id === 'a')!.outlier, false);
assert.equal(s.videos.find((x) => x.id === 'e')!.score, null);

// Most replayed: the opening is skipped; the peak widens over neighbours at ≥ 80%.
const curve = Array.from({ length: 100 }, (_, i) => ({ startS: i, endS: i + 1, value: i < 2 ? 1 : i >= 40 && i <= 43 ? (i === 41 ? 0.6 : 0.5) : 0.1 }));
const p = peakOf(curve)!;
assert.deepEqual([p.startS, p.endS, p.value], [40, 44, 0.6]);

// Steady vs varies.
const t = (o: Partial<VideoTraits>): VideoTraits => ({ projectId: 'x', name: 'x', durationS: 20, shots: 10, shotS: 2, hookS: 1.2, styledCuts: 0.1, sameSetCuts: null, moving: 0.5, onScreenText: 1, person: 0.8, mainKind: 'worn', wordsPerS: 2.5, captions: 'plain, 3 words at a time', ...o });
const c = compareTraits([t({}), t({ durationS: 24, hookS: 1.4 }), t({ durationS: 45, hookS: 1.3, onScreenText: 0.2 })]);
const verdict = (name: string) => c.traits.find((x) => x.name === name)?.verdict;
assert.equal(verdict('hook (first shot)'), 'steady');
assert.equal(verdict('length'), 'varies');
assert.equal(verdict('shots with words on screen'), 'varies');
assert.equal(verdict('punch-ins and jump cuts'), undefined, 'not measured on every video: left out');
assert.equal(verdict('captions'), 'steady');
assert.match(c.notes, /STEADY in every video/);

// Grade: a darker, bluer copy of a picture is flagged; the same picture is not.
const px = Buffer.alloc(64 * 64 * 3);
for (let i = 0; i < 64 * 64; i++) { px[i * 3] = 60 + (i % 150); px[i * 3 + 1] = 50 + (i % 140); px[i * 3 + 2] = 40 + (i % 120); }
const dark = Buffer.from(px.map((x, i) => (i % 3 === 2 ? Math.min(255, x * 0.75 + 40) : x * 0.55)));
assert.deepEqual(gradeNotes(compareGrades(gradeOfPixels(px), gradeOfPixels(px))), []);
const notes = gradeNotes(compareGrades(gradeOfPixels(dark), gradeOfPixels(px)));
assert.ok(notes.some((n) => n.includes('darker')), notes.join(' | '));
assert.ok(notes.some((n) => n.includes('cooler')), notes.join(' | '));

console.log('verify-discover-style: all checks passed');
