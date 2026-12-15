import { notFound } from 'next/navigation';
import { SocialProject } from '@/components/social/SocialProject';
import { pageMayOpen } from '@/lib/api/guard';

export default async function SocialProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A member opens only the videos they made or that are tagged to a channel they manage.
  if (!(await pageMayOpen('social', id))) notFound();
  return <SocialProject id={id} />;
}
