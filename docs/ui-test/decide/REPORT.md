# UI test report: `decide` (copy of the REAL database, 2026-11-20)

Copy: launch.mjs decide --fresh --from-real (newest real dump + copy of generated), signed in as uitest. Steps d01–d19, shots docs/ui-test/decide/shots.
Real data had 3 Social clones (all shot-for-shot), 1 draft, no Edit video upload / VSL run / static ad; missing items were made in the copy.

## Done and checked in the window
A. Edit video uploads in Videos: kind "EDIT VIDEO" (new kind `edit` for runs with voiceId "upload", lib/library/videos.ts), own tab, picture/title/button open /edit-video/<id>, no "Video page"/"Remake" menu items, left out of /vsl Runs and GET /api/runs, creator saved on upload (lib/videoEdit/project.ts; no backfill).
B. Share links: shareBaseUrl() (lib/webhooks/index.ts) = Public URL setting > APP_URL > CT_LAN_URL, loopback never counts; desktop/main.ts passes CT_LAN_URL (staff address, staff access on only); share routes return `base`; lib/shareLink.ts adds "Only this computer can open this link — turn on staff access or set a Public URL" for 127.0.0.1 links. Checked: no setting → note; Public URL → used, no note. Staff-address path checked by script only.
C. "Save as template": one shared rule (lib/social/templateCheck.ts) used by the save route, GET /api/templates/save `blocked`, Videos menu (greyed with reason) and run/Social header buttons (disabled, reason on hover). Checked on a clone made non-matching in the copy, and on a matching one.
D. Planning on the Claude plan priced at 0: estimate checked ("scene plan · on your Claude plan · $0.00"; API key keeps $0.25). Recorded plannerUsd = 0 needs a real planner call: not seen.
E. Cosmetic: frame wait text (not seen — needs generation); Copywriter finished tool step drops "…" (checked with FLO=mock); Edit video toolbar "Last: …" truncates with ellipsis + title, Render final wraps (checked at 3 widths).
Extra bug fixed: Edit video chats showed in the Copywriter chat list (app/api/flo/conversations/route.ts). Checked.

Harness: add-owner.ts wrapped for CommonJS; desktop/dist must be rebuilt for --from-real; a copy takes port 3210 when the installed app is closed.

## Open
1. Template reason only on hover in run/Social headers (visible line = layout change).
2. Staff-address share link not tried with staff access really on.
3. Recorded planner cost 0 not seen in a real run.
