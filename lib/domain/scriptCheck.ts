/**
 * Things in a script that are not meant to be spoken.
 *
 * Every character of the script is read aloud and billed. A script copied out
 * of a document came in with its markdown — a "### Script mẫu" heading, the
 * ``` fences, a whole table of writing tips — and the voice read all of it:
 * a 45-second ad became 132 seconds and 28 shots, planned and paid for before
 * anyone saw a picture. These are refused before anything is generated.
 */
const RULES: { re: RegExp; what: string }[] = [
  { re: /^\s*#{1,6}\s/m, what: 'a markdown heading (a line starting with #)' },
  { re: /```/, what: 'a code fence (```)' },
  { re: /^\s*\|.*\|\s*$/m, what: 'a table row (| … |)' },
  { re: /\*\*[^*\n]+\*\*/, what: 'bold markers (**text**)' },
  { re: /^\s*[-*]\s+\S/m, what: 'a bullet list (- item)' },
];

export function scriptProblems(script: string): string[] {
  return RULES.filter((r) => r.re.test(script)).map((r) => r.what);
}

/** One sentence for an error or a warning, or null when the script is clean. */
export function scriptProblemMessage(script: string): string | null {
  const found = scriptProblems(script);
  if (found.length === 0) return null;
  return (
    `The script contains ${found.join(', ')}. Everything in the script is read aloud — ` +
    `paste only the words the voiceover should say.`
  );
}
