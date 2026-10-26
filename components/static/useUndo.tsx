'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/ui';

/**
 * Undo and redo for an editor's design: every change is a step, except that
 * changes within GAP_MS of each other (typing a word, dragging a slider) are
 * one step. Ctrl/⌘+Z undoes and Ctrl/⌘+Shift+Z or Ctrl+Y redoes — but not
 * while typing in a field, where the browser's own undo of the text applies.
 */
const GAP_MS = 700;
const MAX = 80;

export function useUndo<T>(current: T | null, apply: (value: T) => void) {
  const past = useRef<T[]>([]);
  const future = useRef<T[]>([]);
  const lastAt = useRef(0);
  // How many steps each way, as state: what the buttons show.
  const [counts, setCounts] = useState({ back: 0, forward: 0 });
  const sync = () => setCounts({ back: past.current.length, forward: future.current.length });
  const now = useRef(current);
  useEffect(() => {
    now.current = current;
  }, [current]);

  /** Call with the value as it was BEFORE a change. */
  const record = useCallback((before: T) => {
    const t = Date.now();
    if (t - lastAt.current > GAP_MS) {
      past.current = [...past.current, before].slice(-MAX);
      future.current = [];
      sync();
    }
    lastAt.current = t;
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.at(-1);
    if (prev === undefined || now.current === null) return;
    past.current = past.current.slice(0, -1);
    future.current = [...future.current, now.current];
    lastAt.current = 0;
    apply(prev);
    sync();
  }, [apply]);

  const redo = useCallback(() => {
    const next = future.current.at(-1);
    if (next === undefined || now.current === null) return;
    future.current = future.current.slice(0, -1);
    past.current = [...past.current, now.current];
    lastAt.current = 0;
    apply(next);
    sync();
  }, [apply]);

  /** Forget the steps: the design was replaced from elsewhere (a redesign). */
  const reset = useCallback(() => {
    past.current = [];
    future.current = [];
    sync();
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [undo, redo]);

  return { record, undo, redo, reset, canUndo: counts.back > 0, canRedo: counts.forward > 0 };
}

/** The undo / redo pair for an editor's toolbar. */
export function UndoButtons(props: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <IconButton label="Undo (Ctrl+Z)" variant="secondary" size="sm" onClick={props.undo} disabled={!props.canUndo}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </svg>
      </IconButton>
      <IconButton label="Redo (Ctrl+Shift+Z)" variant="secondary" size="sm" onClick={props.redo} disabled={!props.canRedo}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m15 14 5-5-5-5" />
          <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
        </svg>
      </IconButton>
    </span>
  );
}
