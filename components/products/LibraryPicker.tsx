'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button, Checkbox, Input, Modal } from '@/components/ui';

export interface LibraryItem {
  id: string;
  productName: string;
  link: string;
  tags: string[];
}

/** Pick products of the library to add. */
export function LibraryPicker<T extends LibraryItem>({ library, have, onAdd, onClose }: { library: T[]; have: string[]; onAdd: (list: T[]) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const f = q.trim().toLowerCase();
  const shown = library.filter((p) => !f || [p.productName, p.link, ...p.tags].some((x) => x.toLowerCase().includes(f)));
  return (
    <Modal
      open
      onClose={onClose}
      width={560}
      title="From the product library"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!picked.length}
            onClick={() => {
              onAdd(library.filter((p) => picked.includes(p.id)));
              onClose();
            }}
          >
            Add {picked.length || ''}
          </Button>
        </>
      }
    >
      {library.length ? (
        <div className="space-y-2">
          <Input controlSize="sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, link, tag…" aria-label="Search products" />
          <div className="max-h-80 space-y-1 overflow-y-auto rounded-control border border-line p-2">
            {shown.map((p) => {
              const already = have.includes(p.link);
              return (
                <Checkbox
                  key={p.id}
                  disabled={already}
                  checked={already || picked.includes(p.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((x) => x !== p.id))}
                  label={
                    <span className="min-w-0">
                      <span className="block truncate">{p.productName || p.link}</span>
                      <span className="block truncate text-caption text-ink-3">
                        {already ? 'in the list already · ' : ''}
                        {p.tags.length ? `tags: ${p.tags.join(', ')}` : p.link}
                      </span>
                    </span>
                  }
                />
              );
            })}
            {!shown.length && <p className="p-2 text-caption text-ink-3">Nothing matches.</p>}
          </div>
        </div>
      ) : (
        <p className="text-body text-ink-3">
          The library is empty. Add products in{' '}
          <Link href="/products" className="underline">
            Products
          </Link>
          .
        </p>
      )}
    </Modal>
  );
}
