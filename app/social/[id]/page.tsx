import { SocialProject } from "@/components/social/SocialProject";

export default async function SocialProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SocialProject id={id} />;
}
