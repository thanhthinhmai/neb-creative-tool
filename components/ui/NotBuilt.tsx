import Link from "next/link";

/**
 * Honest placeholder. The sidebar mirrors the full product surface, but only
 * some of it exists — a 404 on a nav item you shipped reads as a bug, and a
 * fake screen reads as a lie. This says which it is.
 */
export function NotBuilt(props: { title: string; blurb: string }) {
  return (
    <div className="mx-auto max-w-[620px] px-8 py-16">
      <h1 className="text-[24px] font-semibold tracking-tight">{props.title}</h1>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">{props.blurb}</p>
      <p className="mt-6 text-[14.5px]">
        <Link href="/create" className="underline">
          Go to Script to Ads (VSL)
        </Link>
      </p>
    </div>
  );
}
