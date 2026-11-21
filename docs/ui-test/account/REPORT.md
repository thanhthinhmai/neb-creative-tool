# UI test report: `account` (agent 1, 2026-11-20)

Steps: docs/ui-test/account/steps, docs/ui-test/wizard/steps. Shots: same folders /shots.

## Tested
Sign-in (create owner, sign out, wrong password, change password, user menu) OK · Accounts summary (fixed #3) · Plans (fixed #1, #2) · API keys (fixed #4) · New account / History / How it works OK · General OK · Proxies OK (#5) · Pacing, Usage, QC & auto-fix OK · Worker OK (desktop wording, see below) · Notifications OK (fake bot only) · Activity (#6) · Users OK (#7; member blocked from /accounts and /settings) · API tokens OK · Webhooks (#8) · Backup DB OK · Backup accounts+settings (#9, #10) · Licenses looked only · /desktop OK · Setup wizard OK (#11–#13) · "Change setup…" not testable (tray only).

## Bugs fixed (all re-tested in the window except #12)
1. **Serious: a second app copy attached to the real app's Chrome** (fixed debugging ports per account). The test copy closed a frozen Flow project tab in the real Flow #2 Chrome and ran status checks in the real Flow, Flow #2 and Muse windows. Nothing was signed out. Fix: lib/browser/chrome.ts writes the started Chrome's id to `<profile>/launched-browser.txt`; chromeIsUp only accepts a match (profiles already used before the fix still count as ours); openChrome refuses a port held by another profile.
2. Accounts copied or restored without a Chrome profile showed "Signed in · Window closed" (lib/browser/status.ts).
3. The summary counted never-connected accounts as ready (components/accounts/Summary.tsx).
4. A wrong xAI key was saved: xAI answers 400 "Incorrect API key" (lib/keys.ts).
5. Proxy timeout read "The operation was aborted due to timeout" (lib/proxy/proxy.ts).
6. Activity named API keys by their hash (components/settings/Activity.tsx).
7. The "user added" toast named a menu item that doesn't exist (components/settings/Users.tsx).
8. Webhook links defaulted to localhost:3000 on desktop: APP_URL set from the app URL as the lowest-priority env (desktop/main.ts).
9. Accounts+settings restore skipped auto-fix-settings.json (lib/accounts/backup.ts allow-list).
10. A stale "Saved…" note stayed up during a restore (components/accounts/Backup.tsx).
11. Wizard: a bad server address gave "Invalid URL" (desktop/main.ts testServer).
12. Wizard text pointed to "Account › Backup" (desktop/setup.html). Not re-checked.
13. Quitting from the setup window wrote desktop-pids.json into the working folder (desktop/main.ts stopAll).

## Not fixed / needs a decision
1. The test copy reached the real license server (project .env.local LICENSE_ADMIN_*). **Harness fixed afterwards:** the copy's .env.local blanks those values, and accounts.json is no longer copied.
2. Desktop wording assumes a terminal (Worker tab "npm run worker", restore dialogs "restart the worker"); desktop has no restart-worker control. Design choice.
3. No UI to edit a proxy or a key's name / Base URL (only Remove, Move to top).
4. Name mismatch: app "Creative Flow" vs wizard and /desktop "CreativeTool".
5. Cosmetic: Pacing clamps 99→8 and says "saved"; Proxies "Used by an API key" (unnamed); xAI refusal shows "(401)"; "Telegram 401" could say the bot token is wrong; Pacing rows lack top padding.
6. Wizard Data folder ignores CT_DATA_DIR (tests only).
7. `npm run build` sometimes fails with "memory allocation failed" (low free RAM); retry works.
