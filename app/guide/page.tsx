import Link from 'next/link';
import { listGuide } from '@/lib/guide';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * The Guide (lib/guide.ts): how to use the app, one article per main task, in
 * the order a new person needs them. Read-only here; edited as files in docs/guide.
 */
export default async function GuidePage() {
  const articles = await listGuide();
  return (
    <PageShell>
      <PageHeader eyebrow="Help" title="Guide" description="Cách dùng app từ đầu đến khi có video: mỗi bài là một việc, đọc theo thứ tự nếu bạn mới dùng." />
      {articles.length === 0 && <Notice tone="warn">Không tìm thấy bài hướng dẫn nào (thư mục docs/guide trống).</Notice>}
      <ol className="grid gap-3 sm:grid-cols-2">
        {articles.map((a) => (
          <li key={a.slug}>
            <Link
              href={`/guide/${a.slug}`}
              className="flex h-full gap-3 rounded-card border border-line bg-surface p-4 transition-colors hover:border-line-strong hover:bg-subtle focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-[14px] font-semibold tabular-nums text-accent">{Number(a.slug.slice(0, 2))}</span>
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold text-ink">{a.title}</span>
                <span className="mt-1 block text-[13.5px] leading-relaxed text-ink-2">{a.summary}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </PageShell>
  );
}
