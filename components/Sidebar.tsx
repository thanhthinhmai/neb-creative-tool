'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Avatar, LogoMark, Menu } from '@/components/ui';

/** Line icons, 24-unit grid, drawn with the current colour. */
const ICONS: Record<string, React.ReactNode> = {
  // Scissors: cutting a video.
  scissors: (
    <>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
    </>
  ),
  flo: (
    <path d="M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0L14.06 8.5a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z" />
  ),
  // A pencil beside a spiral notepad: writing.
  copy: (
    <>
      <path d="M3.5 8h2.5v11a1 1 0 0 1-1 1h-.5a1 1 0 0 1-1-1z" />
      <path d="m3.5 8 1.25-3L6 8" />
      <path d="M10.5 6h9a1.5 1.5 0 0 1 1.5 1.5V17l-3.5 3.5h-7A1.5 1.5 0 0 1 9 19V7.5A1.5 1.5 0 0 1 10.5 6z" />
      <path d="M21 17h-2.5a1 1 0 0 0-1 1v2.5" />
      <path d="M12 4v3.5M15 4v3.5M18 4v3.5" />
      <path d="M11.5 10.5h2.5M12.75 10.5v3M16 10.5h2.5M11.5 16h5" />
    </>
  ),
  create: (
    <>
      <path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </>
  ),
  static: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21" />
    </>
  ),
  videos: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4" />
    </>
  ),
  // A tag: the product library.
  tag: (
    <>
      <path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" />
      <circle cx="7.5" cy="7.5" r="1.5" />
    </>
  ),
  // A clock: jobs that run by themselves at set times.
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  // A rising line over bars: views of the channels' videos over time.
  channels: (
    <>
      <path d="M3 3v16a2 2 0 0 0 2 2h16" />
      <path d="M7 17v-3M11 17v-6M15 17v-4M19 17V8" />
      <path d="m7 10 4-4 4 3 5-5" />
    </>
  ),
  template: (
    <>
      <rect x="3" y="3" width="18" height="7" rx="1" />
      <rect x="3" y="14" width="9" height="7" rx="1" />
      <rect x="16" y="14" width="5" height="7" rx="1" />
    </>
  ),
  account: (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="10" r="3" />
      <path d="M7 20.66V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.66" />
    </>
  ),
  settings: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  key: (
    <>
      <path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" />
      <path d="m21 2-9.6 9.6" />
      <circle cx="7.5" cy="15.5" r="5.5" />
    </>
  ),
  logout: (
    <>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5M21 12H9" />
    </>
  ),
  code: <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />,
  // An open book: the Guide.
  book: <path d="M12 7v14M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />,
  updown: <path d="m7 15 5 5 5-5M7 9l5-5 5 5" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="shrink-0"
    >
      {ICONS[name]}
    </svg>
  );
}

interface Item {
  href: string;
  label: string;
  icon: string;
  /** Other addresses that belong to this item (a video's run page and editor belong to Videos). */
  also?: string[];
  /** Opens in a new tab (pages outside the app shell, like the API docs). */
  external?: boolean;
}

const CREATE: Item[] = [
  { href: '/copywriter', label: 'AI Copywriter', icon: 'copy', also: ['/flo'] },
  { href: '/create', label: 'Video Ads', icon: 'create', also: ['/vsl'] },
  { href: '/static', label: 'Static Ads', icon: 'static' },
  { href: '/edit-video', label: 'Edit video', icon: 'scissors' },
];
const LIBRARY: Item[] = [
  { href: '/videos', label: 'Videos', icon: 'videos', also: ['/runs', '/editor', '/social'] },
  { href: '/templates', label: 'Templates', icon: 'template' },
  { href: '/folders', label: 'Folders', icon: 'folder' },
  { href: '/channels', label: 'Channels', icon: 'channels' },
  { href: '/products', label: 'Products', icon: 'tag' },
  { href: '/schedules', label: 'Schedules', icon: 'clock' },
];
/** For everyone: the Guide (how to use the app, docs/guide) and the API reference (Swagger) for people and agents working with the API. */
const DEVELOPER: Item[] = [
  { href: '/guide', label: 'Guide', icon: 'book' },
  { href: '/docs', label: 'API docs', icon: 'code', external: true }];
const OWNER: Item[] = [
  { href: '/accounts', label: 'Account', icon: 'account' },
  { href: '/settings', label: 'Settings', icon: 'settings' },
];

/**
 * The app shell's navigation: what to make, what was made, and — for the
 * owner — the accounts and settings; the signed-in person at the bottom.
 *   ≥ md  a 248px sidebar, as before.
 *   < md  a top bar (menu · logo · avatar); the menu opens the same sidebar as a
 *         left drawer over the page.
 * The layout renders this next to <main> inside a `md:flex` row.
 */
export function Sidebar({ username, role, folderView, desktop }: { username: string; role: 'owner' | 'member'; folderView?: boolean; desktop?: boolean }) {
  const path = usePathname();
  // A folder opens as the Videos list (/videos?folder=…): it belongs to Folders in the menu.
  const navPath = folderView && path === '/videos' ? '/folders' : path;
  const [drawer, setDrawer] = useState(false);
  const [lastPath, setLastPath] = useState(path);

  // Moving to another page closes the drawer.
  if (lastPath !== path) {
    setLastPath(path);
    if (drawer) setDrawer(false);
  }

  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false);
    window.addEventListener('keydown', esc);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', esc);
      document.body.style.overflow = overflow;
    };
  }, [drawer]);

  return (
    <>
      {/* Phone / small tablet: top bar */}
      <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-line bg-surface/85 px-4 backdrop-blur md:hidden">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu" aria-expanded={drawer} className="-ml-1.5 grid size-10 place-items-center rounded-control text-ink-2 hover:bg-subtle">
          <Icon name="menu" size={20} />
        </button>
        <Link href="/create" className="flex min-w-0 items-center gap-2">
          <LogoMark size={28} />
          <span className="truncate text-[17px] font-bold tracking-tight">Creative Flow</span>
        </Link>
        <span className="ml-auto">
          <Avatar name={username} size={32} />
        </span>
      </header>

      {/* Phone drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[280px] max-w-[85vw] animate-pop-in flex-col bg-surface px-3 pb-3 pt-4 shadow-modal">
            <div className="mb-5 flex items-center justify-between px-1">
              <Brand />
              <button type="button" onClick={() => setDrawer(false)} aria-label="Close menu" className="grid size-10 place-items-center rounded-control text-ink-2 hover:bg-subtle">
                <Icon name="close" size={20} />
              </button>
            </div>
            <Nav path={navPath} role={role} />
            <UserCard username={username} role={role} desktop={desktop} />
          </div>
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-line bg-white/70 px-3 pb-3 pt-5 md:flex">
        <div className="mb-7">
          <Brand />
        </div>
        <Nav path={navPath} role={role} />
        <UserCard username={username} role={role} desktop={desktop} />
      </aside>
    </>
  );
}

function Brand() {
  return (
    <Link href="/create" className="flex items-center gap-2.5 px-3">
      <LogoMark size={32} />
      <span className="text-[21px] font-bold tracking-tight">Creative Flow</span>
    </Link>
  );
}

function Nav({ path, role }: { path: string; role: 'owner' | 'member' }) {
  const active = (it: Item) => [it.href, ...(it.also ?? [])].some((p) => path === p || path.startsWith(`${p}/`));
  const link = (it: Item) => (
    <Link
      key={it.href}
      href={it.href}
      {...(it.external ? { target: '_blank', rel: 'noopener', prefetch: false } : {})}
      aria-current={active(it) ? 'page' : undefined}
      className={`flex items-center gap-3 rounded-control px-3 py-2 text-[15px] transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus ${
        active(it) ? 'bg-selected font-medium text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink'
      }`}
    >
      <Icon name={it.icon} />
      {it.label}
    </Link>
  );
  return (
    <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="space-y-0.5">{CREATE.map(link)}</div>
      <p className="mb-1.5 mt-6 px-3 text-caption font-medium text-ink-3">Library</p>
      <div className="space-y-0.5">{LIBRARY.map(link)}</div>
      <div className="mt-auto space-y-0.5 pt-6">
        {DEVELOPER.map(link)}
        {role === 'owner' && OWNER.map(link)}
      </div>
    </nav>
  );
}

/**
 * The signed-in person: opens a small menu — change password, sign out. In the desktop app on the
 * server computer (`desktop`) the license key signs in: no sign-out, and the password (for other
 * computers) is set in Settings › Users, which does not ask for the current one.
 */
function UserCard({ username, role, desktop }: { username: string; role: 'owner' | 'member'; desktop?: boolean }) {
  const router = useRouter();

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    // The layout reads the session again: without one it shows the sign-in page alone.
    router.replace('/login');
    router.refresh();
  }

  return (
    <div className="mt-3 border-t border-line pt-3">
      <Menu
        up
        align="start"
        label="Account menu"
        className="block w-full"
        items={[
          { label: 'Change password', icon: <Icon name="key" size={16} />, href: desktop ? '/settings?tab=users' : '/login/password' },
          !desktop && { label: 'Sign out', icon: <Icon name="logout" size={16} />, danger: true, onSelect: () => void signOut() },
        ]}
        trigger={(p) => (
          <button type="button" {...p} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-subtle focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus">
            <Avatar name={username} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium leading-tight">{username}</span>
              <span className="block text-[13px] leading-tight text-ink-3">{role === 'owner' ? 'Owner' : 'Member'}</span>
            </span>
            <span className="text-ink-3">
              <Icon name="updown" size={16} />
            </span>
          </button>
        )}
      />
    </div>
  );
}

/** The sidebar, knowing whether the Videos list is showing a folder (?folder=). */
export function SidebarWithFolder(props: { username: string; role: 'owner' | 'member'; desktop?: boolean }) {
  const folder = useSearchParams().get('folder');
  return <Sidebar {...props} folderView={Boolean(folder)} />;
}
