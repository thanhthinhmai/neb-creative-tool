/**
 * No network, no database: the side-by-side player's timing (lib/social/compareSync.ts) and the
 * clip length asked of each kind of video model (lib/social/modelFit.ts).
 *
 *   npm run check:compare
 */
import { referenceTime, shotAt, shotsFit } from '../lib/social/compareSync';
import { clipLengthFor } from '../lib/social/modelFit';
import { joinMotion, withoutCamera } from '../lib/social/motionText';
import { actionWindow, composeReplicaMotion, endFrameLeads, shotWindow } from '../lib/social/replica';
import { clipSecondsFor } from '../lib/providers';
import { withState } from '../lib/social/templateFrame';
import { carryFacts } from '../lib/products/facts';
import { pullsOut } from '../lib/social/cameraPath';
import { cutOf } from '../lib/social/pullOut';
import { measureIssues, type ClipMeasure } from '../lib/social/clipMeasure';
import { endFrameAgain, type FrameQc } from '../lib/social/clipQcTypes';
import { oneCaptionLook } from '../lib/social/onScreenText';
import { settledStart } from '../lib/social/video';

let failed = 0;
const check = (name: string, ok: boolean, got?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || got === undefined ? '' : ` — got ${JSON.stringify(got)}`}`);
};
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.03;

// Ours: reference shot 1, a scene of our own, then reference shot 3 (shot 2 skipped).
const shots = [
  { startS: 0, endS: 2, refStartS: 0, refEndS: 2 },
  { startS: 2, endS: 4, refStartS: null, refEndS: null },
  { startS: 4, endS: 6, refStartS: 5, refEndS: 7 },
];
check('inside a shot both are at the same moment', near(referenceTime(shots, 1.2), 1.2), referenceTime(shots, 1.2));
check('a scene of our own has no counterpart', referenceTime(shots, 3) === null);
check('after a skipped shot the reference jumps', near(referenceTime(shots, 4.5), 5.5), referenceTime(shots, 4.5));
check('the end of a shot stays in that shot', (referenceTime(shots, 1.998) ?? 9) < 2);
check('the cut belongs to the next shot', shotAt(shots, 4) === 2);
check('no shots: the two simply play together', referenceTime([], 3.3) === 3.3);
check('a file of the planned length fits its shots', shotsFit(shots, 6.02, 1));
check('exported 1.2x faster still fits', shotsFit(shots, 5, 1.2));
check('a timeline cut in the editor does not', !shotsFit(shots, 4.5, 1));

const seedvis = clipSecondsFor('grok', 2) !== 2;
if (seedvis) console.log('– Grok by key goes through Seedvis here (6/10/15 s): the xAI lengths are not checked');
else {
  check('Grok by xAI key: a 2 s shot asks for 3 s', clipLengthFor(2, 'grok') === 3, clipLengthFor(2, 'grok'));
  check('…and keeps its first 2.5 s', actionWindow(clipSecondsFor('grok', 3), 2)?.toS === 2.5, actionWindow(3, 2));
}
check('Grok in the browser makes 6 s for the same shot', clipSecondsFor('grokweb', clipLengthFor(2, 'grokweb')) === 6);
check('Omni makes 4 s', clipSecondsFor('flow:Omni 1.2 Flash', clipLengthFor(2, 'flow:Omni 1.2 Flash')) === 4);
const motion = composeReplicaMotion({ subject: 'A hand-held camera drifts left. The jersey hangs still.', genSeconds: 4, shotSeconds: 2, cameraFixed: false });
check('"hand-held" never reaches a copied shot’s prompt', !/hand-?held/i.test(motion) && /slightly drifting camera/.test(motion));

// Two actions in turn that end in a drawn pose get a longer window; every other person shot keeps real pace.
const turn = 'First she stretches the fabric forward. Then she grabs both seams and pulls them out wide. Static camera.';
check('two actions with an end frame: the window reaches the end pose', actionWindow(4, 1.533, true, true, turn)?.toS === 2, actionWindow(4, 1.533, true, true, turn));
check('…without an end frame it stays at real pace', actionWindow(4, 1.533, true, false, turn)?.toS === 1.5);
check('one action, then settling, stays at real pace', actionWindow(4, 1.533, true, true, 'She twirls. She then settles facing the camera.')?.toS === 1.5);
const inTurn = composeReplicaMotion({ subject: turn, genSeconds: 4, shotSeconds: 1.533, cameraFixed: true, hasPerson: true, used: { fromS: 0, toS: 2 } });
check('its prompt names when the pose is reached and does not ask for slow motion', /final pose by second 1\.6/.test(inTurn) && !/slower and smaller/.test(inTurn), inTurn);

// The app makes the push: the clip's prompt loses the camera and nothing else (review of 2026-12-25).
const keeps = (text: string, want: string) => check('kept: ' + want, withoutCamera(text) === want, withoutCamera(text));
keeps(joinMotion('Water pours into the glass.', 'A slow push-in, about 12% closer.'), 'Water pours into the glass.');
keeps(joinMotion('Nothing moves.', 'It pushes in fast, then the sleeve leaves the frame.'), 'Nothing moves.');
keeps('Water pours into the glass. Slow push-in, about 12% closer.', 'Water pours into the glass.');
keeps('A hand tilts the bottle to the left, then holds. Slow push-in of 12%.', 'A hand tilts the bottle to the left, then holds.');
keeps('The jersey hangs still on the rail, front to camera. The camera pushes in 26%.', 'The jersey hangs still on the rail, front to camera.');
keeps('The camera slowly pushes in 12% while steam rises from the mug.', 'Steam rises from the mug.');
keeps('The jersey lies completely still. The camera pushes in slowly and steadily, about 15% closer over the shot, drifting slightly left toward the wordmark. Nothing else moves.', 'The jersey lies completely still. Nothing else moves.');
const zoomed = (subject: string) => composeReplicaMotion({ subject, genSeconds: 4, shotSeconds: 2, cameraFixed: false, used: { fromS: 0, toS: 2.5, cameraPlan: 'edit-zoom' } });
check('something happens: never called a still photograph', ['Water pours into the glass.', 'The wheels of the toy car spin.', 'The phone lies on the table and its screen lights up.', 'A hand lifts the lid.'].every((s) => !/still photograph/.test(zoomed(s + ' Camera: Slow push-in.'))));
check('nothing happens: a still photograph', ['Nothing moves. Camera: Slow push-in.', 'Almost nothing moves. Nothing moves. Camera: Slow push-in.', 'The movement is small and slow. The hem hangs still, and nothing else moves. A steady push-in of about 11%.'].every((s) => /still photograph/.test(zoomed(s))));
const camera = { zoom: 0.15, panX: 0, panY: 0 };
check('a camera measured still gets no push', !shotWindow({ clipSeconds: 4, shotSeconds: 2, camera: { ...camera, kind: 'static' } })?.pushIn);
check('…a push-in does', shotWindow({ clipSeconds: 4, shotSeconds: 2, camera: { ...camera, kind: 'push-in' } })?.pushIn === 0.15);
const leads = (motion: string, productChanges?: boolean) => endFrameLeads({ clipSeconds: 4, shotSeconds: 2, motion, productChanges });
for (const m of ['The jersey turns to show its back with no camera move.', 'The jersey is turned by a hand until its back faces us.', 'A hand is flipping the shoe over.', 'A hand peels the wrap away.', 'A hand puts the cap on the bottle.', 'A hand lifts the lid off the box.']) check('end frame sent: ' + m, leads(m));
for (const m of ['A hand smooths the patch.', 'A hand moves over the jersey. The jersey never turns.', 'Nothing moves. Camera: It pushes in and turns level.']) check('end frame held back: ' + m, !leads(m));
check('the plan’s own word wins', leads('A hand smooths the patch.', true) && !leads('The jersey turns.', false));
const hanger = composeReplicaMotion({ subject: 'The jersey sways on the hand-held hanger. A handheld camera.', genSeconds: 4, shotSeconds: 2, cameraFixed: false });
check('only the camera drifts, not a hand-held thing', /on the hanger/.test(hanger) && /slightly drifting camera/.test(hanger), hanger);

// Facts corrected on a video go back to its product: only the changed lines, never what its page said.
const carried = (p: string, a: string, b: string, want: string) => check('facts kept: ' + JSON.stringify(want), carryFacts(p, a, b) === want, carryFacts(p, a, b));
carried('Twill letters', 'Twill letters\nFrom the page', 'Twill letters\nFrom the page\nNo buttons', 'Twill letters\nNo buttons');
carried('Patch on the left\nTwill letters', 'Patch on the left\nTwill letters\nFrom the page', 'Patch on the right\nTwill letters', 'Twill letters\nPatch on the right');
carried('Added since', 'From the page', 'From the page', 'Added since');
carried('No buttons', '', 'no  buttons', 'No buttons');

check('a state goes to its own frame only', withState('The nook becomes our kit.', 'Its lights are on.') === 'The nook becomes our kit. In this picture: Its lights are on.' && withState('A becomes B.', '') === 'A becomes B.');

check('a pull-out onto unseen parts lands on an end frame', endFrameLeads({ clipSeconds: 4, shotSeconds: 2, motion: 'Nothing moves.', productChanges: false, camera: { kind: 'pull-out', zoom: -0.5, panX: 0, panY: 0 } }));
check('…a small one, a push or a still camera does not', !pullsOut({ kind: 'pull-out', zoom: -0.1 }) && !pullsOut({ kind: 'push-in', zoom: 0.5 }) && !pullsOut({ kind: 'static', zoom: -0.5 }) && !pullsOut(null));

const cut = cutOf({ centerX: 0.95, centerY: 0.5, size: 0.1 }, 0.5);
check('a pull-out’s start stays inside the end frame and near the reference’s move', near(cut.x + cut.size, 1) && near(cut.size, 0.325) && cutOf({ centerX: 0.5, centerY: 0.5, size: 0.9 }, 0.5).size <= 0.576, cut);

const measured = (m: Partial<ClipMeasure>) => measureIssues({ seconds: 2, person: false, amount: 1, timingS: 0, tailOurs: null, tailRef: null, jumps: [], edgesOurs: null, edgesRef: null, stillReference: false, missingIntro: false, drift: null, ...m }).map((i) => i.severity);
check('planned still: too little motion is a note', measured({ amount: 0.3, plannedStill: true }).join() === 'minor', measured({ amount: 0.3, plannedStill: true }));
check('…a frozen clip, or one planned to move, is not', measured({ amount: 0.05, plannedStill: true }).join() === 'severe' && measured({ amount: 0.3 }).join() === 'severe');
check('…too much motion never is', measured({ amount: 3, plannedStill: true }).join() === 'severe');
check('settled start: only an early one counts', settledStart(0.45, 1.6) === 0.45 && settledStart(0.45, 1) === null && settledStart(0.9, 5) === null && settledStart(null, 2) === null);

const qc = (severe: boolean, endDropped?: boolean): FrameQc => ({ verdict: severe ? 'fail' : 'pass', issues: severe ? [{ kind: 'pair_mismatch', severity: 'severe', frame: 'end', note: '' }] : [], checkedAt: '', ...(endDropped ? { endDropped } : {}) });
check('a dropped end frame is sent again once it matches', endFrameAgain(qc(true, true), qc(false), 'e').endFrameToVideo === true);
check('…not while it does not, and the mark stays', !endFrameAgain(qc(true, true), qc(true), 'e').endFrameToVideo && endFrameAgain(qc(true, true), qc(true), 'e').frameQc?.endDropped === true);
check('…and one the plan held back stays held back', !('endFrameToVideo' in endFrameAgain(qc(false), qc(false), 'e')));

const cap = (index: number, textColour: string, textY = 0.81, textHeight = 0.025) => ({ index, onScreenText: 'line ' + index, textY, textHeight, textColour });
const looks = oneCaptionLook([cap(0, '#A28C79'), cap(1, '#473D40', 0.814, 0.023), cap(2, '#E9E3BF', 0.811, 0.027), cap(3, '#FFD400', 0.3, 0.06)]);
check('captions measured in three colours are one white style', looks.slice(0, 3).every((s) => s.textColour === undefined && s.textY === 0.811 && s.textHeight === 0.025), looks);
check('…a title elsewhere keeps its own', looks[3].textColour === '#FFD400');

console.log(failed ? `\n${failed} failed` : '\nAll good');
process.exit(failed ? 1 : 0);
