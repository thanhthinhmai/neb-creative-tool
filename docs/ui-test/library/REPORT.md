# UI test report: Library + re-tests (agent 3, area `create`, 2026-11-20)

Steps docs/ui-test/create/steps (L*, C*); shots docs/ui-test/create/shots 088–190.
Cut short by an out-of-memory event (20:31, which also crashed the real app's DB); report written afterwards.

## Part A — Library: OK
Videos list/tabs/search/filter/sort/"Only mine", rename, open /runs /editor /social, play, download, delete (confirm; trash on disk, no undo UI), templates empty state, image template (save from Static, open, use, edit, delete), share (signed-out view plays, no private data, reviewer approve, stop sharing → expired), /docs renders. Folders: "Not built" page. Move/duplicate: not offered.

## Part B — re-tests: OK
Worker Restart (idle → back in ~8 s; disabled while busy) · key Rename/clear · proxy Edit (name, address) and "Used by" names the key · "Creative Flow" in window title, splash, /desktop · Telegram "(the bot token is wrong)" · Pacing padding (fixed, see 4) · no "npm run worker" on desktop.

## Part C — re-tests: OK
Pricing follows chosen models (Social: OpenAI+fal $0.14, fal+fal $0.25, fal+Flow/Grok browser $0.15; /vsl OpenAI $0.041/starter, plan video $0) · autopilot stopped at frame review when the QC agent failed, no clip job (took ~7 min: 6 retries — fixed afterwards) · /vsl highlights Video Ads · Edit video chips/placeholder English.

## Bugs fixed
1. Edit video items out of step with Videos: rename kept the old name on /edit-video; delete left an edit project with no video (app/api/videos/[id]/route.ts, app/api/video-edit/[id]/route.ts). Re-tested.
2. Two-line menu items overlapped and stole clicks (components/ui/overlay.tsx). Re-tested.
3. DB-restore message now says where to restart the worker (app/api/settings/backup-db/route.ts). Not re-tested (needs a real restore).
4. Pacing rows had no top padding (components/accounts/Pacing.tsx). Re-tested.
5. "Spent: not recorded" shown while a run waits at a review (components/RunProgress.tsx). Built afterwards by the main session; not re-tested.

Main session afterwards: QC agent stops retrying on "not signed in" (lib/social/qcReview.ts); the stop note is no longer nested/cut (lib/queue/autoFix.ts); /vsl allowance text no longer names fal only; proxy dialog "1 account goes".

## Not fixed / decisions
1. Edit video uploads in Videos are labelled "VSL", "Open editor" goes to the timeline editor, they show in /vsl Runs, and have no creator ("Only mine" hides them).
2. Share links on desktop point at 127.0.0.1 (nobody else can open them); /generated files stay reachable after sharing stops (random names).
3. "Save as template" offered for clones that will be refused (skipped shots).
4. Folders not built.
5. Cosmetic: sidebar background ends early when a menu lengthens the page; "UGC 0" tab ignores drafts; API docs title "Creative-tool".
