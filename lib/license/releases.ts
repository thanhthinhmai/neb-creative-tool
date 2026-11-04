/**
 * New desktop versions for licensed computers: the license server reads the
 * newest GitHub release of the (private) repo with its own token
 * (GITHUB_RELEASES_TOKEN) and passes the files on to apps whose lease is in
 * good standing. So no computer needs a GitHub token, and a revoked key gets
 * no more versions.
 */
const REPO = () => process.env.CT_RELEASES_REPO?.trim() || 'thanhthinhmai/neb-creative-tool';
const SERVABLE = /^(latest(-mac)?\.yml|CreativeTool-[\w.-]+\.(exe|dmg|zip))$/;

interface Asset {
  name: string;
  size: number;
  url: string;
}
interface Latest {
  tag: string;
  assets: Asset[];
}

let cache: { at: number; value: Latest } | null = null;

const headers = () => {
  const token = process.env.GITHUB_RELEASES_TOKEN?.trim();
  if (!token) throw new Error('This license server has no GITHUB_RELEASES_TOKEN.');
  return { authorization: `Bearer ${token}`, 'user-agent': 'CreativeTool', 'x-github-api-version': '2022-11-28' };
};

/** The newest release's files that apps may fetch (kept 2 minutes). */
export async function latestRelease(): Promise<Latest> {
  if (cache && Date.now() - cache.at < 2 * 60_000) return cache.value;
  const r = await fetch(`https://api.github.com/repos/${REPO()}/releases/latest`, {
    headers: { ...headers(), accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
  const rel = (await r.json()) as { tag_name: string; assets: Asset[] };
  const value = { tag: rel.tag_name, assets: rel.assets.filter((a) => SERVABLE.test(a.name)).map((a) => ({ name: a.name, size: a.size, url: a.url })) };
  cache = { at: Date.now(), value };
  return value;
}

/** One file of the newest release, streamed from GitHub; null when it is not one of them. */
export async function releaseFile(name: string): Promise<Response | null> {
  const a = (await latestRelease()).assets.find((x) => x.name === name);
  if (!a) return null;
  const r = await fetch(a.url, { headers: { ...headers(), accept: 'application/octet-stream' }, signal: AbortSignal.timeout(30 * 60_000) });
  if (!r.ok || !r.body) throw new Error(`GitHub answered ${r.status}.`);
  return new Response(r.body, {
    headers: { 'content-type': name.endsWith('.yml') ? 'text/yaml' : 'application/octet-stream', 'content-length': String(a.size), 'cache-control': 'no-store' },
  });
}
