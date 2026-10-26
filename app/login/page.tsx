import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth/server';
import { countUsers } from '@/lib/auth/session';
import { LogoMark } from '@/components/ui';
import { LoginForm } from './LoginForm';

export const dynamic = 'force-dynamic';

/** Sign in; with no user yet, the owner account is made here. */
export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await currentUser()) redirect(next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
  const setup = (await countUsers()) === 0;
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <LogoMark size={36} />
          <span className="text-[20px] font-bold tracking-tight text-ink">Creative Flow</span>
        </div>
        <div className="rounded-modal border border-line bg-surface p-6 shadow-card sm:p-8">
          <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-ink">{setup ? 'Create the owner account' : 'Welcome back'}</h1>
          <p className="mb-6 mt-1.5 text-body text-ink-3">
            {setup ? 'This account owns the app: it alone sees Account and Settings and can add other people.' : 'Sign in to continue.'}
          </p>
          <LoginForm setup={setup} next={next ?? null} />
        </div>
      </div>
    </div>
  );
}
