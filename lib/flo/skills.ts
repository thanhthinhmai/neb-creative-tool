/**
 * Flo's skills.
 *
 * Each skill is a slash command that appends a concrete brief to the user's
 * message. This is the same bet the style library makes: the value is not the
 * model, it is the accumulated instruction about what good output looks like
 * for direct-response advertising specifically.
 *
 * Two rules run through all of them:
 *
 *   1. Ground before writing. Every skill is told to read the brand brief and
 *      the project files first. An LLM inventing a mechanism or a proof point
 *      for a supplement brand is not a stylistic problem, it is a legal one.
 *   2. Produce an editable document, never final copy. The human writes the
 *      script; Flo produces the raw material and the structure. That boundary
 *      is the reason this part of the product works at all.
 */
export interface Skill {
  id: string;
  name: string;
  slash: string;
  blurb: string;
  /** Appended to the user's message as an operator brief. */
  prompt: string;
  /** When set, the skill is expected to end by calling save_document. */
  saves?: 'brand_brief' | 'document' | 'research';
}

export const SKILLS: Skill[] = [
  {
    id: 'brand',
    name: 'Brand Knowledge',
    slash: '/brand',
    blurb: 'Research and save one complete canonical Brand Brief.',
    saves: 'brand_brief',
    prompt: `Produce the canonical Brand Brief for the active brand. This document becomes
the grounding every other skill reads, so it must be specific and sourced, not generic.

Cover, with headings: the product and exactly what is in it; the mechanism (how it
actually works, named plainly); the proof that exists today (studies, testimonials,
numbers) and explicitly what proof does NOT exist; the customer — who they are, the
words they use, what they have already tried and why it failed; the competitive set
and how this differs; the brand voice with three verbatim example sentences; and the
claims that must never be made.

Where you do not have information, write "UNKNOWN — needs input from the brand"
rather than filling the gap. A confident invention here poisons every downstream
piece of copy. Save the result with save_document.`,
  },
  {
    id: 'research',
    name: 'Research',
    slash: '/research',
    blurb: 'Map audience beliefs, market awareness, and creative territory.',
    saves: 'research',
    prompt: `Map the market. Produce: current beliefs the audience already holds (and where they
came from); their awareness stage in Schwartz's terms, with the evidence for your
placement; the objections in their own language; what the category has trained them
to expect and therefore tune out; and three creative territories that are open
because nobody in the category is using them.

Be concrete about sourcing — say which claims come from the brand documents, which
from the project files, and which are your inference. Save with save_document.`,
  },
  {
    id: 'teardown',
    name: 'Teardown',
    slash: '/teardown',
    blurb: 'Rip a competitor apart and name the levers worth stealing.',
    saves: 'document',
    prompt: `Tear down the competitor ad or page provided. Work beat by beat: what the hook
does mechanically, where the open loops open and close, how proof is placed relative
to claims, what the offer structure is, and where attention is most likely lost.

Then separate three lists: levers worth stealing (structural, transferable), levers
that only work because of their specific brand equity, and mistakes to avoid. Do not
paraphrase their copy as if it were ours. Save with save_document.`,
  },
  {
    id: 'angles',
    name: 'Angles',
    slash: '/angles',
    blurb: 'Map 10–15 distinct campaign wells across buyer psychology.',
    saves: 'document',
    prompt: `Produce 10-15 genuinely distinct campaign angles. Distinct means a different
belief is being moved, not a different adjective — if two angles could share a hook,
they are one angle.

For each: the belief it targets, the emotional driver, the mechanism claim it leans
on, who it is for, and one sentence of why it could fail. Order them by how much
volume you would put behind them and say why the top three earned that place. Save
with save_document.`,
  },
  {
    id: 'bigidea',
    name: 'Big Idea',
    slash: '/bigidea',
    blurb: 'Find the central idea, name the mechanism, and write the promise.',
    saves: 'document',
    prompt: `Find the big idea. One idea, not a list — the single reframe that makes the
product feel inevitable once believed.

Deliver: the idea in one sentence a stranger would repeat; the named mechanism (give
it a proprietary-sounding but honest name); the promise, stated so it is falsifiable;
the enemy or misconception it displaces; and the proof that must exist for it to
hold. Then argue against it in three sentences. Save with save_document.`,
  },
  {
    id: 'hooks',
    name: 'Hooks',
    slash: '/hooks',
    blurb: 'Anchored hooks across video, overlay, and static formats.',
    saves: 'document',
    prompt: `Write hooks anchored to a stated angle — say which angle each one serves.

Produce three sets: spoken video hooks (first 3 seconds, written to be read aloud),
on-screen overlay hooks (under 8 words, legible muted), and static-image hooks.
Give at least 8 per set. Vary the mechanism — question, pattern interrupt,
specificity, misattribution, callout — and label which each uses so the set can be
tested as a matrix rather than a pile. Save with save_document.`,
  },
  {
    id: 'headlines',
    name: 'Headlines',
    slash: '/headlines',
    blurb: 'Format-specific headlines, subject lines, and titles.',
    saves: 'document',
    prompt: `Write headlines by format, because the constraints differ: advertorial headline
and deck, email subject line and preview text, landing page hero, and ad primary
headline. At least 6 per format.

Respect the real limits — subject lines under 45 characters, previews that do not
repeat the subject, hero headlines that survive being read at a glance. Mark any
headline that makes a claim the brand brief cannot support. Save with save_document.`,
  },
  {
    id: 'loops',
    name: 'Open Loops',
    slash: '/loops',
    blurb: 'Engineer curiosity gaps and their payoffs across a piece.',
    saves: 'document',
    prompt: `Design the curiosity structure for the piece. For each loop: where it opens, what
question it plants, how long it stays open, and exactly where and how it pays off.

Every loop must close. An unpaid loop reads as a bait and costs trust at the moment
the offer appears. Map them on a timeline so overlapping loops are visible, and flag
any stretch longer than about twenty seconds with nothing open. Save with
save_document.`,
  },
  {
    id: 'script',
    name: 'Script',
    slash: '/script',
    blurb: 'A complete VSL with five interchangeable hooks.',
    saves: 'document',
    prompt: `Write a complete VSL script, plus five interchangeable opening hooks that each
work against the same body.

Write it to be SPOKEN: short sentences, no clause stacking, no words that only work
on the page. Mark the beats — hook, reframe, mechanism, proof, objection, offer, CTA.
Target the requested runtime; at a normal read that is roughly 2.6 words per second,
so state your word count and the runtime it implies.

Then say plainly which lines are doing the heaviest lifting and which are filler that
a human should rewrite. This is a first draft for a copywriter, not finished copy.
Save with save_document.`,
  },
  {
    id: 'ugc',
    name: 'UGC',
    slash: '/ugc',
    blurb: 'Talking-head UGC scripts, ready to read.',
    saves: 'document',
    prompt: `Write talking-head UGC scripts ready to be read to camera by a real person.

They must sound spoken, not written — contractions, false starts where natural, one
idea per breath. No line a person would be embarrassed to say. Include a bracketed
direction track (what is on screen, what they are holding, where they look) next to
the words. Provide three variants at different lengths. Save with save_document.`,
  },
  {
    id: 'advertorial',
    name: 'Advertorial',
    slash: '/advertorial',
    blurb: 'Long-form advertorials and listicles.',
    saves: 'document',
    prompt: `Write a long-form advertorial. Editorial voice throughout — it should read as
something worth reading even to someone who never buys.

Structure: a story or observation that earns the first scroll, the problem reframed,
the mechanism explained so a layperson gets it, proof placed immediately after each
claim, objections handled in the reader's own words, then the offer as the obvious
next step rather than a pivot. Include the required advertising disclosure. Save with
save_document.`,
  },
  {
    id: 'native',
    name: 'Native Copy',
    slash: '/native',
    blurb: 'Long-form first-person or authority primary text.',
    saves: 'document',
    prompt: `Write long-form native primary text — the kind that reads as a post rather than
an ad. Pick and state one voice: first-person customer, or named authority.

First-person means specific and slightly imperfect: a date, a number, a thing that
went wrong. Authority means credentialed and measured, no hype. Either way, no
marketing cadence, no rule of three, no closing call to action that breaks the voice.
Save with save_document.`,
  },
  {
    id: 'fromref',
    name: 'From Reference',
    slash: '/fromref',
    blurb: "Rewrite a proven reference structure with this brand's substance.",
    saves: 'document',
    prompt: `Take the reference piece provided and rebuild it for this brand.

First, extract its STRUCTURE explicitly: beat order, where proof sits, the shape of
its transitions, its rhythm. Then write the new piece against that skeleton using
this brand's mechanism, proof and voice. Copy the architecture, never the sentences —
if a line could appear in both pieces, rewrite it. Show the skeleton above the draft
so the borrowing is auditable. Save with save_document.`,
  },
  {
    id: 'doctor',
    name: 'Doctor',
    slash: '/doctor',
    blurb: 'Score and repair the weak beats without losing what works.',
    saves: 'document',
    prompt: `Diagnose the piece provided, then repair it.

Score each beat 1-5 on: clarity, specificity, believability, and momentum. Name the
three weakest beats and say precisely why each is weak. Then rewrite ONLY those
beats, leaving everything else untouched, and show them side by side with the
original.

Explicitly list what you did not change and why — a rewrite that quietly flattens
what was working is the usual failure here. Save with save_document.`,
  },
  {
    id: 'captions',
    name: 'Captions',
    slash: '/captions',
    blurb: 'Meta primary text, headlines, descriptions.',
    saves: 'document',
    prompt: `Write Meta ad copy sets: primary text, headline and description, as matched
triplets that work together rather than three separate lists.

Give at least six sets. Respect truncation — the primary text must land its point
before the "See more" fold at roughly 125 characters. Vary length across the sets so
short and long can be tested. Save with save_document.`,
  },
  {
    id: 'visual-direction',
    name: 'Visual Direction',
    slash: '/visual-direction',
    blurb: 'A visual direction brief, ready for Script → Ads.',
    saves: 'document',
    prompt: `Write a visual direction brief that can be pasted straight into the Script → Ads
visual brief field.

Cover: the world of the ad (setting, palette, light); which character style suits it
and why; whether explainer shots are needed and for which claims; the recurring
character described concretely enough to be restated on every shot; whether the
product should appear and where; and any shot that must exist.

Keep motion notes conservative — these are 3-8 second image-to-video clips, and
asking for large motion is the most common cause of a bad take. Do not write image
prompts; the pipeline writes those. Save with save_document.`,
  },
  {
    id: 'format-script',
    name: 'Format Script',
    slash: '/format-script',
    blurb: 'Clean hooks and body copy for handoff.',
    saves: 'document',
    prompt: `Clean up the script provided for handoff into Script → Ads.

Strip stage directions, beat labels, speaker names and commentary. Normalise
punctuation so a text-to-speech read breathes correctly — full stops where the read
should stop, commas where it should pause, no ellipses or em dashes that a voice
model will mishandle. Spell out numerals and symbols the way they should be spoken.

Output the clean body as one block, then the alternate hooks separately. Do not
change the words themselves beyond what the read requires. Save with save_document.`,
  },
  {
    id: 'email',
    name: 'Email',
    slash: '/email',
    blurb: 'Campaigns, flows, and founder emails.',
    saves: 'document',
    prompt: `Write email. State which of the three you are producing: a campaign send, a flow
step (say which flow and which position), or a founder note.

Each needs subject, preview text, body, and one clear call to action. Founder notes
must sound like one person typing, not a brand — no header image implied, no
marketing cadence. For flows, say what triggers the send and what the previous
message said, so the sequence has continuity. Save with save_document.`,
  },
];

const BY_SLASH = new Map(SKILLS.map((s) => [s.slash, s]));
const BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

export function getSkill(idOrSlash: string): Skill | undefined {
  return BY_ID.get(idOrSlash) ?? BY_SLASH.get(idOrSlash);
}

/** Parse a leading slash command out of a message, if present. */
export function extractSkill(text: string): { skill: Skill | null; rest: string } {
  const match = text.match(/^\s*(\/[a-z-]+)\s*/i);
  if (!match) return { skill: null, rest: text };
  const skill = BY_SLASH.get(match[1].toLowerCase());
  if (!skill) return { skill: null, rest: text };
  return { skill, rest: text.slice(match[0].length) };
}
