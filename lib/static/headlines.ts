/**
 * Headline-sized lines from a piece of writing (an AI Copywriter document, or
 * text passed in ?headlines=): list items and short lines, without markdown
 * marks, numbering or quotes; headings and long paragraphs are left out.
 */
export function headlinesFrom(text: string, max = 12): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^#{1,6}\s/.test(line) || /^[-*_]{3,}$/.test(line) || line.startsWith('|')) continue;
    line = line
      .replace(/^(?:[-*+•]|\d+[.)])\s+/, '')
      .replace(/^\*\*(.+?)\*\*:?\s*/, (_m, label) => (/^(hook|headline|h\d|option|angle)\b/i.test(label) ? '' : `${label} `))
      .replace(/^(?:hook|headline|option)\s*\d*\s*[:—-]\s*/i, '')
      .replace(/[*_`]/g, '')
      .replace(/^["“'‘]+|["”'’]+$/g, '')
      .trim();
    if (line.length < 4 || line.length > 110) continue;
    if (!out.includes(line)) out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Whether a document is a list of hooks/headlines rather than prose about the
 * product (which belongs in the facts): most of its lines are list items or
 * short lines that are not sentences.
 */
export function looksLikeHeadlines(text: string, found = headlinesFrom(text)): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,6}\s/.test(l) && !/^[-*_]{3,}$/.test(l));
  const listy = lines.filter((l) => /^(?:[-*+•]|\d+[.)])\s+/.test(l) || /^["“]/.test(l) || (l.length <= 70 && !/[.!?…]$/.test(l)));
  return found.length >= 2 && listy.length >= lines.length * 0.6;
}
