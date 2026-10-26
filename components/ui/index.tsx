/**
 * The shared UI kit — import everything from '@/components/ui'.
 * See ./README.md for the component list and usage.
 */
export * from './core';
// Client overlays: named re-exports (a server barrel must not `export *` across a client boundary).
export { Modal, confirmDialog, toast, UiHost, Menu } from './overlay';
export type { MenuItem, ToastTone } from './overlay';
