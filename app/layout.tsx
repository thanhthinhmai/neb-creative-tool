import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { SystemStatus } from '@/components/SystemStatus';
import { Suspense } from 'react';
import { Sidebar, SidebarWithFolder } from '@/components/Sidebar';
import { UiHost } from '@/components/ui';
import { currentUser } from '@/lib/auth/server';

// Inter, with Vietnamese glyphs: product names and copy are often Vietnamese.
const inter = Inter({ subsets: ['latin', 'vietnamese'], variable: '--font-inter', display: 'swap' });

export const metadata: Metadata = {
  title: 'Creative Flow',
  description: 'Turn a script into a finished ad.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Not signed in (the sign-in page, a shared review link): the page alone, no menu.
  const user = await currentUser().catch(() => null);
  if (!user) {
    return (
      <html lang="en" className={inter.variable}>
        <body className="bg-canvas text-ink antialiased">
          {children}
          <UiHost />
        </body>
      </html>
    );
  }
  return (
    <html lang="en" className={inter.variable}>
      <body className="bg-canvas text-ink antialiased">
        {/* A row from md up (sidebar + page); on a phone the sidebar is a top bar above the page. */}
        <div className="min-h-screen md:flex">
          {/* Playground and Editor are off the menu: the first is not built, and the Editor opens from a video. */}
          <Suspense fallback={<Sidebar username={user.username} role={user.role} />}>
            <SidebarWithFolder username={user.username} role={user.role} />
          </Suspense>
          <main className="min-w-0 flex-1 overflow-x-clip">
            <SystemStatus />
            {children}
          </main>
        </div>
        <UiHost />
      </body>
    </html>
  );
}
