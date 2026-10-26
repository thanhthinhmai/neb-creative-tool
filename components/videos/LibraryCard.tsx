import type { ComponentProps, ReactNode } from 'react';

/**
 * A library card (Videos, Templates): the picture on top, the text and
 * actions below. Only the picture is clipped to the rounded corners, so a ⋯
 * menu opened from the actions can spill out of the card (the kit's MediaCard
 * clips the whole card, which cut the menu off).
 */
export function LibraryCard({
  media,
  overlay,
  aspect = '4/5',
  selected,
  className,
  children,
  ...rest
}: { media: ReactNode; overlay?: ReactNode; aspect?: string; selected?: boolean } & ComponentProps<'article'>) {
  return (
    <article
      className={[
        'group relative flex h-full flex-col rounded-card border bg-surface transition-shadow hover:shadow-pop',
        selected ? 'border-accent ring-2 ring-focus' : 'border-line',
        className ?? '',
      ].join(' ')}
      {...rest}
    >
      <div className="relative overflow-hidden rounded-t-[calc(var(--radius-card)-1px)] bg-subtle" style={{ aspectRatio: aspect }}>
        {media}
        {overlay && <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-2">{overlay}</div>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3.5">{children}</div>
    </article>
  );
}
