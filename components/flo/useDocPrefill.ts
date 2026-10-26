'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * Hand-off from the AI Copywriter: a page opened with `?doc=<id>` (from a saved
 * script, hooks or research — components/flo/DocViewer.tsx) gets that
 * document's text once, through `fill`. Used by the script wizard (the script),
 * Video Ads (the brief) and Static Ads (the facts and headlines).
 *
 *   useDocPrefill(setScript)
 *
 * `fill` gets the markdown body and the title; returns nothing; called at most
 * once per page load. Nothing happens without the parameter.
 */
export function useDocPrefill(fill: (body: string, title: string) => void): string | null {
  const id = useSearchParams().get('doc');
  const done = useRef(false);
  const fillRef = useRef(fill);
  useEffect(() => {
    fillRef.current = fill;
  });
  useEffect(() => {
    if (!id || done.current) return;
    done.current = true;
    void fetch(`/api/flo/documents/${id}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.document) fillRef.current(String(j.document.body ?? ''), String(j.document.title ?? ''));
      })
      .catch(() => {});
  }, [id]);
  return id;
}
