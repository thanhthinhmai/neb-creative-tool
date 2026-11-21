import { ImportCreate } from '@/components/create/ImportCreate';

export const dynamic = 'force-dynamic';

/** Many videos from a CSV or Excel file, made one at a time (lib/social/batch.ts startImport). */
export default function ImportPage() {
  return <ImportCreate />;
}
