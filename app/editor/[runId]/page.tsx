import { Editor } from "@/components/editor/Editor";

export default async function EditorPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return <Editor runId={runId} />;
}
