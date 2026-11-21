import { Button, Card, CardHeader, Empty, Notice, PageHeader, PageShell } from '@/components/ui';
import { latestReleases, type DesktopRelease } from '@/lib/desktop/releases';

export const dynamic = 'force-dynamic';

const SYSTEM: Record<string, string> = {
  'win-x64': 'Windows',
  'mac-arm64': 'Mac with Apple silicon (M1 and later)',
  'mac-x64': 'Mac with Intel',
  'mac-universal': 'Mac',
};

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

/** Download the desktop app: the installers this server hands out (the releases folder). */
export default function DesktopDownloads() {
  const releases = latestReleases();
  const win = releases.filter((r) => r.os === 'win');
  const mac = releases.filter((r) => r.os === 'mac');
  return (
    <PageShell width="narrow">
      <PageHeader
        eyebrow="Desktop app"
        title="Install Creative Flow"
        description="The app opens this server in its own window and updates itself. Choose “Connect to the team’s server” when it asks, and type this page’s address."
      />
      {!releases.length ? (
        <Empty title="No installers here yet">
          The team server fills this page from GitHub Releases when an update token is set, or copy a release’s files into its
          releases folder (tray icon › Updates › Releases folder).
        </Empty>
      ) : (
        <div className="space-y-4">
          {win.length > 0 && (
            <Card>
              <CardHeader title="Windows" description="Windows 10 or 11. Installs for your user only: no administrator needed." />
              <Downloads list={win} />
              <Notice className="mt-4" title="Windows warns the first time">
                The app is not signed, so Windows shows “Windows protected your PC”. Click <b>More info</b>, then <b>Run anyway</b>.
                Updates install by themselves after that.
              </Notice>
            </Card>
          )}
          {mac.length > 0 && (
            <Card>
              <CardHeader title="macOS" description="Open the DMG and drag CreativeTool to Applications." />
              <Downloads list={mac} />
              <Notice className="mt-4" title="macOS blocks the first start">
                The app is not signed by Apple. After the first try, open <b>System Settings › Privacy &amp; Security</b> and click
                <b> Open Anyway</b>. On a Mac the app tells you when a new version is here: download it again from this page and drag it
                over the old one. Nothing is lost.
              </Notice>
            </Card>
          )}
        </div>
      )}
    </PageShell>
  );
}

function Downloads({ list }: { list: DesktopRelease[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {list.map((r) => (
        <Button key={r.name} variant="primary" href={`/api/desktop/updates/${r.name}`} external>
          {SYSTEM[`${r.os}-${r.arch}`] ?? `${r.os} ${r.arch}`} · {r.version} · {mb(r.size)}
        </Button>
      ))}
    </div>
  );
}
