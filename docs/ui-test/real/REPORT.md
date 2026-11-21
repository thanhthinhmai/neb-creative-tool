# UI test report: `real` (real data + live sign-ins, 2026-11-20 21:35–22:15)

Steps docs/ui-test/real/steps · shots docs/ui-test/real/shots. Window was signed in as the owner. No sign-in/consent/buy dialogs touched. Spend: Flow 24 credits (2 × Omni 1.2 Flash 4 s), API ≈ $0.01 (ElevenLabs); all Claude on the plan. Settings changed and restored: QC & auto-fix tries 5→2→5, QC agent generations 3→0→3; Copywriter model Haiku→Opus 5.5.

## Tested
1. Accounts (look only): OK — Flow 1780 credits, Flow #2, Muse, Claude · plan signed in; **Grok · browser not connected, ChatGPT · direct not signed in**.
2. Copywriter with real Claude: OK (streamed answer ~7 s, chat deleted).
3. Social clone, autopilot, Flow Nano Banana Pro + Omni 1.2 Flash, estimate $0.00: analysis → frames → app frame check redraw → **QC agent frame review finished** → clip → clip QC → agent review → export; export check caught a real one-frame jump in the Omni clip and stopped (run "Clone ready").
4. Script→Ads, autopilot: frame → QC agent approve → clip → export; export check failed on length (bug 2).
5. Edit video with real Claude: OK (trim last second, preview 5.0 s, Render final 1080×1920 with audio).
6. Cleanup: every "UI test" item deleted (files in trash, emptied after a week).

## Bugs fixed (tsc + build pass; not re-tested in the window — would need another paid Flow clip)
1. Run page stopped polling at a resting status while autopilot kept working (stale "QC agent is reviewing" for 6+ min): components/RunProgress.tsx polls while qcRounds.autoFix.state === 'working'.
2. Every /vsl run under autopilot failed the export length check: deliver() in lib/queue/autoFix.ts divided by runs.speed (voice tempo, already in the timings) instead of the project's export speed; also disabled reference-based export checks when voice speed ≠ 1. Verified on the real export file (1.1 fails, 1 passes).

## Needs a decision
1. Clones with skipped shots get no measured clip checks (qcReferenceFor returns nothing when run length ≠ reference length); needs each shot's reference start stored on the segment.
2. Auto-fix budget does not limit plan spending (Flow/ChatGPT priced $0): only tries / QC-agent counts limit Flow credits (worst case ~96 credits for one 4 s Omni shot at defaults).
3. Planning shows as API cost ($0.25 estimate, $0.07 spent) although it runs on the Claude plan; plan credits (Flow) never shown as spend.
4. Export check failure → autopilot stops at "Clone ready" without fixing (by design).
5. Accounts: ChatGPT · direct and Grok · browser need signing in; Flow #2 / Claude readings hours old.
6. Cosmetic: "a frame takes a few seconds" (Nano Banana Pro ~40 s); frame-check label "Lettering made wrong" used for a colour finding; red "problem found" box next to "every frame passed" during agent redraws; Copywriter finished tool step keeps "…"; Edit video "Last: trimmed…" shrinks to "L"; faint Flow sparkle mark on Nano Banana frames; Social summary shows "New words · Brielle · UGC" before analysis; "5-hour 0% reset since".
