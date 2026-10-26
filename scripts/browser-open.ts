/**
 * Open the tool's own Chrome for a consumer service, to sign in by hand.
 *
 *   npm run browser:open -- flow
 *
 * Sign in in that window and leave it open: the worker drives the same window.
 * The login is kept in the service's profile (lib/browser/chrome.ts), so this
 * is needed once, and again only when the session expires.
 */
import { BROWSER_SERVICES, openChrome, profileDir, type BrowserService } from '../lib/browser/chrome';

async function main() {
  const service = (process.argv[2] ?? 'flow') as BrowserService;
  const s = BROWSER_SERVICES[service];
  if (!s) {
    console.error(`Unknown service "${service}". Known: ${Object.keys(BROWSER_SERVICES).join(', ')}`);
    process.exit(1);
  }
  await openChrome(service);
  console.log(`${s.name}: Chrome is open on ${s.url}`);
  console.log(`Profile: ${profileDir(service)}`);
  console.log('Sign in there by hand and leave the window open; the worker uses it.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
