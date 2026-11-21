# UI test report: `cap` (copy of the REAL database, 2026-11-21)

Spend $0.37 API (4 OpenAI frames, 2 fal Seedance v1.5 clips); no Flow. No bugs found; no code changed.

- Migration 0004_segment_ref_window ran on the real schema copy (migrate.log: applying 0004_segment_ref_window → up to date (applied 1)).
- Settings › QC & auto-fix "Flow credits per run": 60 + hint; 0 saves and sticks; -1 / 2.5 rejected with the whole-number message; back to 60.
- Regression: the 3 real runs (run page, editor) and Videos open with no errors with null ref windows.
- Per-shot reference: clone of real "49ers Vice City" with shots 2–3 skipped. Our shot 2 (2.267–4.994 s) stores ref window 8.933–11.66 s; frames, measured clip numbers (edgesRef 109.6 / tailRef 0.70 / amount 0.67 vs reference from 8.933 s 108.6 / 0.72 / 0.68; clock time would give 160.5 / 0.38 / 0.41), motion-risk and speed round all use the shot's own window. A real 3-frame glitch flagged as "Picture jumps".
- Flow cap (script docs/ui-test/cap/flowcap-check.ts, copy is read-only): credit table correct; fal runs never stop on the cap; with Flow default and cap 10 the preview stops with "the next fix (~12 Flow credits) would pass the run's limit of 10 Flow credits — approve or fix by hand"; QC agent check gives the same words.
- Export check on the skipped-shot clone: real export flagged only the real glitch; synthetic videos (docs/ui-test/cap/export-check.ts) show black/frozen stretches of the reference excused on the shot's own window and flagged where the reference shows a picture.

Notes: picture checks need Claude (not in copies); API models not offered in the run picker (by design); old jobs sized with today's default model; failed Flow takes count in full (decide if refusals should count 0).
