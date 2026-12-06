import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * Small markdown for the copywriter's replies and documents: headings, bullet
 * and numbered lists, tables (hooks and headlines often come as one), bold,
 * italics, inline code, quotes and rules. Not a dependency on purpose — this is
 * what the model writes, and nothing it writes runs as HTML.
 *
 * Links `[text](href)` show as their text unless the caller passes `link`, which
 * says where each one goes (null: text only) — the Guide does (lib/guide.ts
 * guideHref). App paths open in the app, web addresses in a new tab.
 */

type LinkFn = (href: string) => string | null;
const LINK_CLASS = 'font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent';

function inline(text: string, key: string, link?: LinkFn): ReactNode[] {
  const parts = text.split(/(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g);
  return parts.map((p, i) => {
    const k = `${key}-${i}`;
    const a = p.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (a) {
      const to = link?.(a[2]);
      if (!to) return <span key={k}>{inline(a[1], k)}</span>;
      return /^https?:/.test(to) ? (
        <a key={k} href={to} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {inline(a[1], k)}
        </a>
      ) : (
        <Link key={k} href={to} className={LINK_CLASS}>
          {inline(a[1], k)}
        </Link>
      );
    }
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4)
      return (
        <strong key={k} className="font-semibold text-ink">
          {p.slice(2, -2)}
        </strong>
      );
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2)
      return (
        <code key={k} className="rounded bg-subtle px-1 py-0.5 font-mono text-[0.92em]">
          {p.slice(1, -1)}
        </code>
      );
    if ((p.startsWith('*') && p.endsWith('*')) || (p.startsWith('_') && p.endsWith('_'))) if (p.length > 2) return <em key={k}>{p.slice(1, -1)}</em>;
    return <span key={k}>{p}</span>;
  });
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

export function Markdown({ text, className = '', link }: { text: string; className?: string; link?: LinkFn }) {
  if (!text) return null;
  const il = (t: string, k: string) => inline(t, k, link);
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    // A fenced code block: kept as written, scrolling sideways inside its own box.
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      out.push(
        <pre
          key={`code${i}`}
          className="max-w-full overflow-x-auto rounded-control border border-line bg-subtle px-3.5 py-3 font-mono text-[13px] leading-relaxed text-ink"
        >
          {code.join('\n')}
        </pre>,
      );
      continue;
    }

    // A table: header row, separator row, body rows.
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const body: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(cells(lines[i++]));
      i--;
      out.push(
        <div key={`t${i}`} className="max-w-full overflow-x-auto rounded-control border border-line">
          <table className="w-full border-collapse text-[14px]">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j} className="border-b border-line-strong bg-subtle px-3 py-2 text-left text-caption font-semibold text-ink-2">
                    {il(h, `h${i}${j}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri} className="border-b border-line">
                  {r.map((c, j) => (
                    <td key={j} className="px-3 py-2 align-top text-ink-2">
                      {il(c, `c${i}${ri}${j}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const size = heading[1].length <= 1 ? 'text-section' : heading[1].length === 2 ? 'text-[16px] font-semibold' : 'text-subsection';
      out.push(
        <p key={i} className={`pt-2 font-semibold text-ink ${size}`}>
          {il(heading[2], `hd${i}`)}
        </p>,
      );
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push(<hr key={i} className="border-line" />);
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      out.push(
        <p key={i} className="border-l-2 border-line-strong pl-3 text-ink-2">
          {il(quote[1], `q${i}`)}
        </p>,
      );
      continue;
    }
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      out.push(
        <p key={i} className="flex gap-2 pl-1">
          <span className="w-5 shrink-0 text-right tabular-nums text-ink-3">{numbered[1]}.</span>
          <span className="min-w-0">{il(numbered[2], `n${i}`)}</span>
        </p>,
      );
      continue;
    }
    const bullet = line.match(/^(\s*)[-*•]\s+(.*)$/);
    if (bullet) {
      out.push(
        <p key={i} className="flex gap-2" style={{ paddingLeft: `${4 + Math.min(bullet[1].length, 6) * 6}px` }}>
          <span className="shrink-0 text-ink-3">•</span>
          <span className="min-w-0">{il(bullet[2], `b${i}`)}</span>
        </p>,
      );
      continue;
    }
    out.push(<p key={i}>{il(line, `p${i}`)}</p>);
  }
  return <div className={`min-w-0 space-y-2.5 break-words text-body leading-relaxed text-ink ${className}`}>{out}</div>;
}
