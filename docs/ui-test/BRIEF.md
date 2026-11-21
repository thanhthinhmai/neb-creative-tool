# UI test brief (for test agents)

Goal: test the desktop app feature by feature **through its window, like a person**:
click, type, upload, wait for text, look at screenshots. Never call the app's HTTP
API (curl, fetch, `page.request`, or anything other than what the UI itself sends) to
make something happen or to check a result. Reading code, logs and the database to
understand a bug you found in the UI is fine.

## Tools

- `node scripts/ui-test/launch.mjs <area> [--fresh]`: opens an isolated test copy of the
  desktop app (own data in `%TEMP%\ct-uitest\<area>`, own DB, port 3211+, CDP 9333).
  `--fresh` = empty DB + static account files (API keys, proxies, settings) copied
  from the real data. **Live sign-ins (Flow / ChatGPT / Meta Chrome profiles, Claude
  plan, Codex) are not copied on purpose.** Never copy them yourself: a cloned Google
  session or a refreshed OAuth token can sign the user's real app out.
- `node scripts/ui-test/launch.mjs <area> --quit`: quits the copy cleanly. Always quit
  before you finish.
- `npx tsx scripts/ui-test/run.mts <area> <step.ts>`: runs one step. `step.ts` does
  `export default async ({ page, shot, log }) => { ... }` with Playwright (`page` is the
  app window). The window state stays between steps, so write small steps. Screenshots
  land in `docs/ui-test/<area>/shots/`; console errors, page errors and HTTP >=400
  responses seen during the step are printed. Put step files in `docs/ui-test/<area>/steps/`.
  Look at the screenshots (Read the png): a step that "passed" can still show a broken screen.
- Logs: `%TEMP%\ct-uitest\<area>\data\logs\` (next, worker, desktop) and `desktop.out`.

## Hard rules

- Never touch the real app: port 3210, `E:\Creative Tool`, `%APPDATA%\CreativeTool`.
  The dev server on port 3000 is the user's. Leave it alone.
- Never click Google / Flow / ChatGPT sign-in buttons that open real sign-in flows or
  rights-consent dialogs, never buy, upgrade or change plans, and never delete or
  rotate the real API keys at their providers. Inside the test copy you may add, edit
  and delete things freely (it is a copy).
- Spending credits: keep generations few and small (shortest video, fewest shots,
  one image). If generation needs a sign-in that isn't there, note it and move on.
- Test login: create the owner account in the test copy as `uitest` / `uitest-pass-123`.
- Fixing: when you find a real bug, fix it in the source (smallest correct change, match
  the code style around it), then **re-test it in the UI**. The test copy runs the
  production build, so after a code change run `npm run build` (app code) and/or
  `npm run desktop:build` (desktop/ code), then relaunch your copy
  (`--quit`, then launch without `--fresh` to keep its data). Run `npx tsc --noEmit -p .`
  before finishing. Do NOT commit. Don't refactor or "improve" things that work.
  If a fix is big or risky, or it is a design question, don't do it: report it.
- Never edit `.env.local`, `drizzle/` migrations by hand-ALTER, or the user's untracked
  files under `docs/qc-arena/` and `scripts/qc-arena/`.
- Kill what you start (see memory: TaskStop leaves child trees on Windows).

## Report (your final message)

1. What you tested (feature → result: OK / bug fixed / bug not fixed / could not test + why).
2. Each bug: what the user sees, steps to reproduce, screenshot path, root cause, the fix
   (files changed), and whether the re-test in the UI passed.
3. Things not fixed and why. Anything that needs the user's decision.
Write the same report to `docs/ui-test/<area>/REPORT.md`.

## Area `real`: this code on the user's REAL data (only when the brief you were given says so)

`node scripts/ui-test/launch.mjs real` runs this project's build on the user's real setup
(%APPDATA%\CreativeTool, data E:\Creative Tool, live Flow / ChatGPT / Claude / Grok sign-ins,
port 3210). It refuses while the installed app runs. A pg_dump and a copy of browser\*.json were
taken first (E:\Creative Tool\backup\*before-ui-test*). Everything above still applies, plus:

- **Create only, named "UI test …"; delete only what you created.** Never delete, rename, move or
  edit the user's own runs, videos, templates, folders, chats, documents or edit projects.
- **Never**: restore a backup, add/remove/turn off users, change a password, revoke tokens,
  touch Licenses, Proxies, API keys, accounts (connect / sign out / rotate / remove), Pacing,
  Notifications or Webhooks. Settings › General and QC & auto-fix: change only if a test needs it,
  write down the old value, and put it back before you finish.
- Never click Flow's rights-consent dialog or anything that buys, upgrades or accepts terms.
- Spending cap for the whole run: **$2 of API money and 30 Flow credits**; prefer plan accounts
  (Flow, ChatGPT direct, Claude plan) over paid APIs; shortest clips, fewest shots.
- **Memory:** this PC has ~0.5 GB free RAM. An out-of-memory event already crashed the real
  database once (2026-11-20 17:47). Never run `npm run build` (or anything heavy) while the real
  app copy runs: `--quit` first, build, then launch again. No second test copy at the same time.
- Code fixes are allowed as usual, but re-test them on `real` only for features that need live
  sign-ins; anything else re-test on a test copy.
- At the end: delete your "UI test" items, put settings back, `node scripts/ui-test/launch.mjs real --quit`.
  The main session reopens the installed app.
