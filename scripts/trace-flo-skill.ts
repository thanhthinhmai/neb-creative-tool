/**
 * Trace exactly what a skill turns into on the way to the model.
 * Run: npm run trace:flo
 *
 * Answers one question: is Skills real plumbing or a menu that does nothing?
 * It prints the actual bytes buildHistory() produces, side by side with the
 * previous inline version, so the difference is evidence rather than a claim.
 */
import { buildHistory, type StoredTurn } from '../lib/flo/history';
import { extractSkill, getSkill, SKILLS } from '../lib/flo/skills';
import { getCreateMode } from '../lib/flo/create';

function turn(role: 'user' | 'assistant', text: string, skill: string | null = null): StoredTurn {
  return { role, content: [{ type: 'text', text }], skill };
}

/** The version that shipped before this trace — kept to show the failure. */
function buildHistoryOld(stored: StoredTurn[], rawText: string, createMode: string | null) {
  const { rest } = extractSkill(rawText); // <- computed ONCE, from the newest message
  return stored.map((m, i) => {
    if (m.role !== 'user') return { role: 'assistant', content: '(assistant)' };
    const text = (m.content as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('');
    const turnSkill = m.skill ? getSkill(m.skill) : null;
    const brief = [
      turnSkill ? `[skill ${turnSkill.slash}]` : '',
      i === stored.length - 1 && createMode ? getCreateMode(createMode)?.instruction : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const userText = turnSkill ? rest || text : text; // <- the bug
    return { role: 'user', content: brief ? `${userText}\n---\n${brief}` : userText };
  });
}

const thread: StoredTurn[] = [
  turn('user', '/angles beef organ capsules for women over 40', 'angles'),
  turn('assistant', 'Here are twelve angles…'),
  turn('user', '/hooks now write hooks for angle 3', 'hooks'),
];

console.log('\n════ 1. Does a slash command resolve to a real skill? ════\n');
const parsed = extractSkill('/hooks now write hooks for angle 3');
console.log(`  input       "/hooks now write hooks for angle 3"`);
console.log(`  skill       ${parsed.skill?.name ?? 'NONE'}  (${parsed.skill?.slash})`);
console.log(`  rest        "${parsed.rest}"`);
console.log(`  prompt      ${parsed.skill?.prompt.length ?? 0} chars of real brief`);
console.log(`  registry    ${SKILLS.length} skills, ${SKILLS.filter((s) => s.saves).length} of them save a document`);

console.log('\n════ 2. What the OLD code sent for a 2-turn thread ════\n');
for (const m of buildHistoryOld(thread, '/hooks now write hooks for angle 3', 'document')) {
  const body = String(m.content).split('\n')[0];
  console.log(`  ${m.role.padEnd(9)} ${body}`);
}
console.log('\n  ^ turn 1 said "beef organ capsules for women over 40".');
console.log('    It now reads as the SECOND message. The thread is corrupted.');

console.log('\n════ 3. What the FIXED code sends ════\n');
const fixed = buildHistory({ stored: thread, createMode: 'document' });
for (const m of fixed) {
  const body = String(m.content).split('\n')[0];
  console.log(`  ${m.role.padEnd(9)} ${body}`);
}

console.log('\n════ 4. Full first user message as the model receives it ════\n');
const first = String(fixed[0].content);
console.log(
  first
    .split('\n')
    .slice(0, 14)
    .map((l) => `  │ ${l}`)
    .join('\n'),
);
console.log(`  │ … (${first.length} chars total)\n`);

console.log('════ 5. Is the brief actually there? ════\n');
const angles = getSkill('angles')!;
const hooks = getSkill('hooks')!;
const last = String(fixed[2].content);
const checks: [string, boolean][] = [
  ['turn 1 keeps its own text', first.includes('beef organ capsules for women over 40')],
  ['turn 1 carries the Angles brief', first.includes(angles.prompt.slice(0, 60))],
  ['turn 3 keeps its own text', last.includes('now write hooks for angle 3')],
  ['turn 3 carries the Hooks brief', last.includes(hooks.prompt.slice(0, 60))],
  ['turn 3 does NOT carry the Angles brief', !last.includes(angles.prompt.slice(0, 60))],
  ['create mode lands on the last turn only', last.includes('save_document') && !first.includes(getCreateMode('document')!.instruction)],
  ['the slash itself is stripped before the model sees it', !first.startsWith('/angles')],
];
let bad = 0;
for (const [label, ok] of checks) {
  if (!ok) bad++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
}

console.log('\n════ 6. Who consumes it ════\n');
console.log('  FLO=mock      -> mockFlo() ignores `history` entirely. The brief is');
console.log('                   built and would be sent, but no model reads it.');
console.log('  FLO unset     -> runFlo() passes `history` to client.messages.stream().');
console.log('                   That path has NOT been executed here (no API key).\n');

process.exitCode = bad === 0 ? 0 : 1;
