/**
 * Scoring a candidate voice against a catalogue slot.
 *
 * Gender alone is not enough. A real ElevenLabs account is usually full of
 * voices collected for whatever the owner was doing before — this one holds 95,
 * mostly sleep, meditation and ASMR narration. Matching on gender picks a
 * whispering bedtime voice for a direct-response ad, which is worse than no
 * match at all because it looks like it worked.
 *
 * So the score is explicit and printable: every pick can be explained, audited
 * and overridden by hand in voices.generated.json.
 */

export interface Candidate {
  id: string;
  name: string;
  gender?: string;
  accent?: string;
  age?: string;
  useCase?: string;
  descriptive?: string;
  description?: string;
}

export interface SlotCriteria {
  gender: 'male' | 'female';
  accent: string;
  /** Deliberate search terms for this slot, from the catalogue. */
  search?: string;
  /** Some slots genuinely want an older voice (a "grandpa storyteller"). */
  preferAge?: string;
}

/**
 * How well each ElevenLabs use_case suits a direct-response video sales letter.
 * An ad read is closest to `advertisement`, then the conversational registers.
 * `narrative_story` is the default label on most library voices so it scores
 * neutral rather than badly.
 */
const USE_CASE_FIT: Record<string, number> = {
  advertisement: 30,
  social_media: 20,
  informative_educational: 16,
  conversational: 16,
  narrative_story: 8,
  entertainment_tv: 2,
  characters_animation: 0,
};

/**
 * Disqualifying, not merely penalised.
 *
 * This account was built for sleep and meditation content, so most of its 95
 * voices are ASMR, hypnosis and bedtime narration. This product makes
 * direct-response ads — a whispered sleep voice reading a sales script is never
 * the right answer, so scoring it low was too weak. It is excluded.
 */
const EXCLUDE = /sleep|asmr|whisper|meditat|hypno|bedtime|lullab|guided\s*relax|affirm|scripture|bible/i;

export interface Scored {
  candidate: Candidate;
  score: number;
  reasons: string[];
}

export function scoreVoice(slot: SlotCriteria, c: Candidate): Scored {
  const reasons: string[] = [];
  let score = 0;

  const haystack = [c.name, c.description, c.descriptive, c.useCase]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (EXCLUDE.test(haystack)) {
    return { candidate: c, score: -1000, reasons: ['sleep/meditation voice — excluded'] };
  }

  const gender = (c.gender ?? '').toLowerCase();
  if (gender === slot.gender) {
    score += 40;
  } else if (!gender) {
    // Unlabelled voices are usually the owner's own clones. Usable, but we
    // cannot verify the gender, so they rank below a confirmed match.
    score += 10;
    reasons.push('gender unlabelled');
  } else {
    return { candidate: c, score: -1000, reasons: ['wrong gender'] };
  }

  const accent = (c.accent ?? '').toLowerCase();
  if (accent === slot.accent.toLowerCase()) {
    score += 15;
    reasons.push(accent);
  } else if (accent && accent !== 'standard') {
    score -= 8;
    reasons.push(`${accent} accent`);
  }

  const useCase = (c.useCase ?? '').toLowerCase();
  if (useCase in USE_CASE_FIT) {
    score += USE_CASE_FIT[useCase];
    reasons.push(useCase);
  }

  // Term overlap with the slot's deliberate search string.
  const terms = (slot.search ?? '').toLowerCase().split(/\s+/).filter((t) => t.length > 3);
  const hits = terms.filter((t) => haystack.includes(t));
  if (hits.length) {
    score += hits.length * 10;
    reasons.push(`matches ${hits.join('/')}`);
  }

  const age = (c.age ?? '').toLowerCase();
  if (slot.preferAge) {
    if (age === slot.preferAge) {
      score += 20;
      reasons.push(`${age} as wanted`);
    }
  } else if (age === 'old') {
    score -= 10;
    reasons.push('old');
  }

  return { candidate: c, score, reasons };
}

/** Best unused candidate for a slot, or null when nothing scores acceptably. */
export function pickBest(
  slot: SlotCriteria,
  candidates: Candidate[],
  taken: Set<string>,
  floor = 20,
): Scored | null {
  const ranked = candidates
    .filter((c) => !taken.has(c.id))
    .map((c) => scoreVoice(slot, c))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  if (!best || best.score < floor) return null;
  return best;
}
