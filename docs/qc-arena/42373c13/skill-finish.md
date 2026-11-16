# Run 6b6ffa8b (skill arm): what is still off

Final export is `/generated/aac50f8f10e15bc776850e39.mp4`, exported 2026-11-14 at about 12:41 UTC.
It is 13.33 s of video and 13.35 s of audio, the same length as the reference. Sound runs to the end. There are no black frames and no frozen gaps between shots.

| Shot | State | What is still off |
|---|---|---|
| 1 (0–2.8 s) | Auto-fix take 2, check ⚠ | The jersey drops in, bobs and settles front-on. The reference drops in showing the **back** (name and number), then turns to the front at about 1.6 s. Ours never shows the back, and its motion comes about 0.26 s off the reference's timing. The World Series "2026" is soft at small size. |
| 2 (2.8–3.93 s) | My frame and clip regeneration, then a free cut (raw 0–2.1 s) | The close-up holds until about 0.7 s, then a quick pull-back ends on the hand at the hanger, which follows the reference. The pull-back frames are soft and briefly ghosted, like a whip. The check says the move is a little weaker than the reference (0.42×, limit 0.45×). The new start frame stretches the gap between the patch and RAYS slightly (frame check ✕); it is visible for only 0.7 s. A tiny garbled mark sits under the sleeve logo in the last frames. The end frame now reads 2026 (the first take read 2028). |
| 3 (3.93–5.3 s) | My regeneration with a stricter motion text | Fast pull-back in the first 0.3 s, like the reference. During it the background lockers change: the "TB DÍAZ" nameplate becomes a plain "DÍAZ". After that the jersey still sways a little, where the reference is almost still (the check measures 4.4× the reference's motion). |
| 4 (5.3–7.33 s) | Free cut of the first clip (raw 4.05–7.5 s) | A quick turn front → back by about 0.4 s, then it holds on the back, as in the reference. For the first 0.1–0.2 s, while the front is still visible, the image-right sleeve shows a blue square patch instead of the ray logo. |
| 5 (7.33–13.35 s) | **No video: free "still" (start frame, slow push-in)** | Flow refused every clip from this frame with "prominent people" (4 refusals). The check says the talent looks too much like a real person. No generations are left (10 of 10 used, 4 of them lost to "all Flow accounts busy" errors fired back to back by the auto-fix). The model stays in the reference's leaning, ankle-crossed pose for 6 s and never stands up: lifeless next to the reference. **The poster text is removed**: the planned overlay included a planning note ("(end: + … at bottom)"), and even shortened to "WORLD SERIES. RAYS PRIDE." the app's centred overlay covered the jersey's wordmark (the model stands right of centre). The reference's left-half poster text ("COLD DAYS. DAWG PRIDE. / LAYER UP… / product name") has no counterpart. |

## Notes on the app (seen during the run)
- When Flow was rate-limited, the auto-fix queued 4–5 tries per shot in the same second. Each one failed with "busy", yet each counted toward the 10-try limit (vendorCalls=1). Shots 3 and 5 lost 4 tries each this way.
- Twice at about 12:06–12:23, the "redraw_frame" approach produced a start frame that was the unchanged reference (red Georgia vest, with the caption burned in). A clip was then made from it for shot 3 (I cancelled one of those jobs).
- A shot whose clip was refused has no clip, so its slot renders black under the text instead of falling back to the start frame.
