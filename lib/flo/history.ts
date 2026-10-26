import type Anthropic from '@anthropic-ai/sdk';
import { extractSkill, getSkill } from './skills';
import { getCreateMode } from './create';

/**
 * Rebuild a stored thread into what actually goes to the model.
 *
 * Two things happen here that are invisible in the UI:
 *
 *   - Each turn's skill brief is re-applied, so a replayed conversation
 *     behaves the way it did live. The user sees "write me hooks"; the model
 *     sees that plus the several-hundred-word Hooks brief.
 *   - The create-mode instruction is applied to the LAST turn only, because it
 *     describes what this turn should leave behind, not what past turns did.
 *
 * Extracted from the route handler so it is testable on its own — the previous
 * inline version had a bug that only showed up on the second turn of a
 * conversation and was invisible to every single-turn test.
 */
export interface StoredTurn {
  role: 'user' | 'assistant';
  content: unknown;
  skill: string | null;
}

export function buildHistory(args: {
  stored: StoredTurn[];
  createMode?: string | null;
}): Anthropic.MessageParam[] {
  const lastIndex = args.stored.length - 1;

  const turns: Anthropic.MessageParam[] = args.stored.map((m, i) => {
    if (m.role !== 'user') {
      // Replayed as the words only. Older rows could end on a tool call with no
      // result, which the API refuses; plain text replays on either backend.
      const said = ((m.content as { type: string; text?: string }[]) ?? [])
        .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
        .join('')
        .trim();
      return { role: 'assistant', content: said || '(no reply)' };
    }

    const text = (m.content as { type: string; text?: string }[])
      .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
      .join('');

    // Strip THIS message's own leading slash command. Reading the remainder
    // off the incoming request instead is what broke multi-turn threads: every
    // earlier skill turn had its text replaced by the newest message's text.
    const { rest: ownText } = extractSkill(text);

    const turnSkill = m.skill ? getSkill(m.skill) : null;
    const brief = [
      turnSkill ? `[skill ${turnSkill.slash}]\n${turnSkill.prompt}` : '',
      i === lastIndex && args.createMode ? getCreateMode(args.createMode)?.instruction : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      role: 'user',
      content: brief ? `${ownText}\n\n---\n${brief}` : ownText,
    };
  });

  // Two turns of one side in a row (a reply that never came) read as one.
  const merged: Anthropic.MessageParam[] = [];
  for (const t of turns) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === t.role && typeof prev.content === 'string' && typeof t.content === 'string') prev.content = `${prev.content}\n\n${t.content}`;
    else merged.push({ ...t });
  }
  return merged;
}

/** Text of a turn, whatever shape it was stored in. */
function textOf(content: Anthropic.MessageParam['content']): string {
  if (typeof content === 'string') return content;
  return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

/**
 * The same thread as one prompt, for the Claude plan: the Agent SDK takes a
 * prompt, not a message list. Earlier turns go in as a transcript of what was
 * said (their skill briefs left out — they already did their work); the new
 * message keeps its brief and create-mode instruction.
 */
export function buildTranscript(history: Anthropic.MessageParam[]): string {
  if (!history.length) return '';
  const last = history[history.length - 1];
  const earlier = history.slice(0, -1);
  const lines = earlier
    .map((m) => {
      const t = textOf(m.content).split('\n\n---\n')[0].trim();
      if (!t) return '';
      return `${m.role === 'user' ? 'USER' : 'YOU (the AI Copywriter)'}:\n${t}`;
    })
    .filter(Boolean);
  const now = textOf(last.content).trim();
  if (!lines.length) return now;
  return `The conversation so far:\n\n${lines.join('\n\n')}\n\n---\nThe user's new message:\n\n${now}`;
}
