import Link from 'next/link';
import { guideHref, listGuide, readGuide } from '@/lib/guide';
import { Markdown } from '@/components/flo/Markdown';
import { GuideList } from '@/components/guide/GuideList';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** One Guide article, the list of all of them beside it, and the next one at the bottom. */
export default async function GuideArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [articles, article] = await Promise.all([listGuide(), readGuide(slug)]);
  if (!article) {
    return (
      <PageShell>
        <PageHeader eyebrow="Guide" title="Không có bài này" back={{ href: '/guide', label: 'Guide' }} />
        <Notice tone="warn">Bài hướng dẫn “{slug}” không tồn tại. Chọn một bài trong danh sách Guide.</Notice>
      </PageShell>
    );
  }
  const at = articles.findIndex((a) => a.slug === slug);
  const next = at >= 0 ? articles[at + 1] : undefined;
  return (
    <PageShell width="wide">
      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10">
        <aside className="mb-6 lg:sticky lg:top-6 lg:mb-0 lg:self-start">
          <Link href="/guide" className="mb-2 block px-3 text-caption font-medium text-ink-3 hover:text-ink">
            Guide
          </Link>
          <GuideList articles={articles} current={slug} />
        </aside>
        <article className="min-w-0 max-w-[760px]">
          <PageHeader eyebrow={`Guide · Bài ${Number(slug.slice(0, 2))}`} title={article.title} />
          <Markdown text={article.markdown} link={guideHref} />
          {next && (
            <Link
              href={`/guide/${next.slug}`}
              className="mt-10 flex items-center justify-between gap-4 rounded-card border border-line bg-surface p-4 hover:border-line-strong hover:bg-subtle"
            >
              <span className="min-w-0">
                <span className="block text-caption text-ink-3">Bài tiếp theo</span>
                <span className="block text-[15px] font-semibold text-ink">{next.title}</span>
              </span>
              <span aria-hidden className="text-ink-3">→</span>
            </Link>
          )}
        </article>
      </div>
    </PageShell>
  );
}
