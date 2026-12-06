import Link from 'next/link';
import type { GuideArticle } from '@/lib/guide';

/** The articles in order, the open one marked: beside the article on a wide screen, above it on a phone. */
export function GuideList({ articles, current }: { articles: GuideArticle[]; current?: string }) {
  return (
    <nav aria-label="Guide articles">
      <ol className="space-y-0.5">
        {articles.map((a) => {
          const on = a.slug === current;
          return (
            <li key={a.slug}>
              <Link
                href={`/guide/${a.slug}`}
                aria-current={on ? 'page' : undefined}
                className={`flex gap-2.5 rounded-control px-3 py-2 text-[14px] leading-snug transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus ${
                  on ? 'bg-selected font-medium text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink'
                }`}
              >
                <span className="w-5 shrink-0 text-right tabular-nums text-ink-3">{Number(a.slug.slice(0, 2))}</span>
                <span className="min-w-0">{a.title}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
