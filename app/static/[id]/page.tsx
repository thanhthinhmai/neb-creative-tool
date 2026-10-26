import { StaticEditor } from '@/components/static/StaticEditor';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StaticEditor id={id} />;
}
