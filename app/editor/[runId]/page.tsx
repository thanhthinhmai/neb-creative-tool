import { notFound } from 'next/navigation';
import { Editor } from '@/components/editor/Editor';
import { pageMayOpen } from '@/lib/api/guard';

export default async function EditorPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  // A member opens only the videos they made or that are tagged to a channel they manage.
  if (!(await pageMayOpen('run', runId))) notFound();
  return <Editor runId={runId} />;
}
