# UI kit — `@/components/ui`

The one look for every screen. Tokens live in `app/globals.css`; components live in `core.tsx` (server-safe) and `overlay.tsx` (client). Import everything from `@/components/ui`.

Rules (an ESLint guard warns on the first four):
- No text under 12px. Use the type tokens below, not `text-[11px]`.
- Greys are `text-ink` / `-2` / `-3` / `-4`, never `text-black/NN`. `ink-4` is only for placeholders and disabled states.
- The primary button is `<Button variant="primary">` (or `bg-ink`), never `bg-[#1c1c1a]`.
- No gradient buttons. The rose→violet gradient is only for `LogoMark` / `Avatar`.
- Violet is the only accent. Rose is `danger` only.
- No card inside a card. A list inside a card is a flush `<List>`.
- Destructive actions go in a `⋯` `<Menu>` with `confirmDialog()`, never as a resting red link on every card.
- Light only: `color-scheme: light` is set. Do not add dark overrides.

## Tokens (Tailwind classes)

| Group | Classes |
|---|---|
| Text | `text-ink` titles · `text-ink-2` body · `text-ink-3` captions/helper · `text-ink-4` placeholder/disabled |
| Type | `text-display` 32 · `text-title` 28 · `text-section` 18 · `text-subsection` 15 · `text-body` 14.5 · `text-secondary` 13.5 · `text-caption` 12.5 (each has its line-height; title/section/subsection/display are 600) |
| Lines | `border-line` (cards, dividers) · `border-line-strong` (controls, dashed empties) · `divide-line` |
| Surfaces | `bg-canvas` page · `bg-surface` cards/inputs · `bg-subtle` hover/track · `bg-selected` selected row/nav |
| Accent | `text-accent` `bg-accent` `hover:bg-accent-hover` `bg-accent-soft` `border-accent-line` |
| Status | `text-success` `bg-success-soft` `border-success-line` (same for `warn`, `danger`) |
| Focus | `focus-visible:ring-4 focus-visible:ring-focus` |
| Radii | `rounded-control` 10 · `rounded-card` 16 · `rounded-modal` 20 · `rounded-full` |
| Shadows | `shadow-card` · `shadow-pop` (menus, toasts) · `shadow-modal` |
| Widths | `max-w-page-wide` 1280 · `max-w-page` 1100 · `max-w-page-narrow` 880 (prefer `PageShell`) |
| Misc | `tabular-nums` on counts, costs and durations · `no-scrollbar` for side-scrolling strips · `animate-pop-in` · `animate-toast-in` |

## Page structure

```tsx
import { PageShell, PageHeader, Button } from '@/components/ui';

<PageShell width="wide">            {/* wide | default | narrow | full */}
  <PageHeader
    eyebrow="Library"                 // the sidebar group or a short kind — never the title again
    title="Videos"
    description="Everything you have made — open one to edit, export or reuse it."
    actions={<Button variant="primary" href="/create">New video ad</Button>}
    back={{ href: '/videos' }}        // detail pages: Back button left of the title
  />
  …
</PageShell>
```

- `PageShell` gives one gutter (`px-4 sm:px-6 lg:px-8`, `py-6 lg:py-8`) and the widths: **wide** for Videos, Static Ads, Templates, Create · **default** for Run, Social, Static editor · **narrow** for Settings, Account, forms · **full** for the Editor and Copywriter.
- `SectionHeader title description actions` is a heading between cards.
- Section rhythm: `space-y-6` between cards, `space-y-4` inside a card.

## Components

| Component | Use |
|---|---|
| `Button variant size href external` | `primary` is the one main action · `accent` is AI/generate (max one per view) · `secondary` · `ghost` (toolbars, Back) · `danger` · `link`. Sizes `sm` h-8 (cards, rows) · `md` h-10 (default) · `lg` h-11 (wizard Next, login). `buttonClass(variant, size, extra)` gives the classes for a `<Link>` or `<a>`. |
| `IconButton label variant size href` | Icon-only (▶, ⋯, undo, zoom). `label` is required: aria-label plus tooltip. `size-8` or `size-10`. |
| `Card padded` / `CardHeader title description actions` | A white section `rounded-card border-line p-5 lg:p-6`. |
| `MediaCard media overlay aspect selected` | A thumbnail tile with a fixed media box (default `4/5`, so 9:16 frames don't make the grid endless). `overlay` sits top-left over the media (checkbox, badges); children are the body (title `text-[14.5px] font-medium line-clamp-2`, meta `text-caption text-ink-3`, `sm` actions). |
| `Segmented options value onChange size` | Filters and toggles (All/Social/UGC, 9:16/1:1). `size="sm"` for inspectors. (`Tabs` is a deprecated alias.) |
| `PageTabs tabs value onChange` | Underline tabs for sections of a page (Settings, Account). Give each tab `href` to keep the address shareable. Scrolls sideways on a phone. |
| `Badge tone pulse` / `KindTag` | Pills: `neutral` · `accent` · `success` · `warn` · `danger`. Mapping: ready/done = success, review/QC/near limit = warn, failed/refused = danger, queued/running = accent + `pulse`, draft = neutral. `KindTag` is the quiet SOCIAL/UGC/VSL tag. |
| `Input controlSize` / `Select` / `Textarea` / `Field label hint error` | One control style (`h-10`, so inputs line up with md buttons; `controlSize="sm"` is h-8). `Select` has a matching chevron. `CONTROL` / `CONTROL_SIZE` give the raw classes. |
| `Checkbox label` / `Switch checked onChange label` / `Slider label value min max step onChange format` | Use `Switch` for on/off settings. A `Slider` always shows its name and value. |
| `List bordered` / `ListRow leading title meta actions` | Rows of jobs, users, proxies, activity: `min-h-14 px-4 py-3`, hover `bg-subtle`. With more than two actions, use a `⋯` `Menu`. |
| `Table` / `Th numeric` / `Td numeric` | Data tables. Headers are `text-caption text-ink-3`; `numeric` right-aligns and adds `tabular-nums`. |
| `Empty icon title action` | Empty state with one line and a primary action. |
| `Notice tone title action` | Inline notice: `info` · `success` · `warn` · `danger`. |
| `Spinner size` / `Skeleton className` | Loading. Shape skeletons like the cards or rows that will appear. |
| `LogoMark size` / `Avatar name size` | Brand mark and user avatar (the only gradients). |

## Overlays (client components)

```tsx
'use client';
import { Modal, Menu, confirmDialog, toast, IconButton } from '@/components/ui';

// Confirm instead of window.confirm — name the object and what happens.
if (!(await confirmDialog({ title: `Delete “${name}”?`, message: 'Its 13 clips are removed.', danger: true }))) return;

// Feedback instead of grey inline text.
toast('Saved');                                       // success
toast('Could not save', { tone: 'error' });
toast('Exported', { action: { label: 'Open', onClick: () => window.open(url) } });

// ⋯ menu
<Menu items={[
  { label: 'Rename', onSelect: rename },
  { label: 'Open plan', href: `/social/${id}` },
  'divider',
  { label: 'Delete', danger: true, onSelect: remove },
]} />                                                  // default trigger is a ⋯ button; pass trigger={(p) => <button {...p}>…</button>} for your own

// Modal
<Modal open={open} onClose={() => setOpen(false)} title="Brand kit" description="Colours and fonts on composites."
  footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
  …
</Modal>
```

- `Modal`: Esc and overlay click close it, focus stays inside, it becomes a bottom sheet on a phone, and page scroll is locked. Put `data-autofocus` on the control that should get focus first.
- `confirmDialog()` resolves `true` or `false`. It falls back to `window.confirm` when `<UiHost/>` is not mounted.
- `toast()` stacks bottom-right, up to 4 at a time. It dismisses after 4 s (7 s for errors).
- `Menu` supports ↑ ↓ Enter Esc and closes on an outside click. `align="start|end"`; `up` opens it above the trigger.
- `<UiHost/>` is mounted once in `app/layout.tsx`. Don't mount it again.

## App shell

`components/Sidebar.tsx`:
- **From `md` up:** the 248px sidebar.
- **Below `md`:** a sticky top bar (`h-14`) with a menu button that opens the same navigation as a left drawer.

`<main>` has `min-w-0 overflow-x-clip`, so a wide child can't push the page sideways. Grid and flex children that hold long text still need `min-w-0`. The system banner (`components/SystemStatus.tsx`) sticks under the top bar (`top-14 md:top-0`).
