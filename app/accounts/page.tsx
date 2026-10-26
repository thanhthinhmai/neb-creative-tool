import { AccountsPage } from '@/components/accounts/AccountsPage';

export const dynamic = 'force-dynamic';

/** The AI accounts: plans signed in (Flow, ChatGPT, Claude) and API keys (?tab=keys). */
export default async function Accounts({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <AccountsPage initialTab={tab === 'keys' ? 'keys' : 'plans'} />;
}
