import { Button, Empty, PageShell } from '@/components/ui';

/** A member opened a page only the owner may see (proxy.ts sends them here). */
export default function Forbidden() {
  return (
    <PageShell width="narrow" className="grid min-h-[70vh] place-items-center">
      <Empty
        className="w-full max-w-[480px] border-solid bg-surface"
        icon={
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        }
        title="Only the owner can open this"
        action={
          <Button href="/" variant="primary">
            Back to the app
          </Button>
        }
      >
        Accounts, proxies, keys and settings are managed by the app’s owner. Ask them if something there needs changing.
      </Empty>
    </PageShell>
  );
}
