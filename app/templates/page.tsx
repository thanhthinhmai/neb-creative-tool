import { TemplatesLibrary } from '@/components/templates/TemplatesLibrary';

/** Every template: video (a finished video's recipe) and image (a reference ad, with or without its proven design). ?focus=<id> scrolls to one. */
export default async function TemplatesPage({ searchParams }: { searchParams: Promise<{ tab?: string; focus?: string }> }) {
  const { tab, focus } = await searchParams;
  return <TemplatesLibrary initialTab={tab === 'image' ? 'image' : 'video'} focus={focus ?? null} />;
}
