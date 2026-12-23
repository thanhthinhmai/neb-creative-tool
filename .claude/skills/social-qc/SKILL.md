---
name: social-qc
description: Quality-check a Social clone or template run shot by shot against its reference video — frames before the videos are paid for, clips after they are made, and the exported video. Use whenever a Social run reaches frame review, when its clips come back, before telling the user a clone is done, and when the user asks to review, check, QC or compare a clone ("kiểm tra", "review lại", "so với video mẫu").
---

# Social clone QC

The user judges a clone by putting it next to the reference video. Do the same,
before they have to: every shot, every time, from images and measurements, not
from the prompts. A shot is not "fine" until you have looked at its sheets.

The bar is the reference and the shots the user already accepted, not what
the prompt asked for. Report what you checked, what failed, and the fix — in
Vietnamese, short, per shot.

## 0. The automatic check already ran

The worker checks every Social frame and clip as it is made
(`lib/social/clipQc.ts`) and stores what it found — `segments.frameQc`
(frames vs the reference frame and the product photos) and `segments.qc`
(12 moments of the clip vs the start frame, photos and reference). Both show
on the run page and in the editor. Read them first (query the two columns),
then do the full review below; the automatic checks see small tiles and miss
subtle things.

What the automatic checks see (Opus 5.5, `QC_MODEL` in lib/social/analyze.ts):
the 12 small moments, plus two close looks — **mark close-ups** (the frame
check lists where the start frame shows names, numbers, logos, patches:
`frameQc.marks`; the clip check crops each at full size from the clip at
10–90 %) and **sudden changes** (lib/social/clipMeasure.ts `localChanges`:
every frame on a coarse grid, up to 3 moments where one area changes far more
than the rest — rows of before/at/after crops for Claude to judge). Still
missed by them: anything outside the marks that changes slowly, sound, and
whole-frame feel — that is this review's job.

**When the user finds a problem the check passed:** record it with the shot's
"Report a problem the check missed" (or POST /api/segments/<id>/generate
`{action:"report_miss", stage:"clip"|"frame", note}`) — it is kept in
`runs.qc_rounds.misses`, told to every later check of that shot, appended to
the template shot's QC notes on a template run, and the shot is checked again.
Do this for each miss you confirm in a review too, so the app learns it.

When a severe defect comes from the wording of the prompt (two parts that
disagree — a framing sentence about the sleeve with a view of the chest), the
checks also store a rewritten Picture / Motion (`suggestion`), shown with "Use
it and Redraw frame" / "Put into the fields to edit" / "Use it and Regenerate
clip". In the terminal, do the same: when the fix is new words, write them out
for the user before anything is redrawn. A redraw with the same words repeats
the same defect.

**Auto-fix (Settings › QC & auto-fix, lib/queue/autoFix.ts).** When the owner turns it on, the worker regenerates red frames/clips itself until they pass (tries, same-fault, refusal and budget limits; shots marked "Keep as is" are skipped) and runs the whole-run rounds — all frames, all clips, speed (lib/queue/qcRounds.ts, runs.qc_rounds). Preview what it would do: GET /api/runs/<id>/auto-fix?preview=1. When it is off, the rule below holds.

**Measured clip checks (lib/social/clipMeasure.ts)** run inside every clip check, no AI: timing against the reference (`timing_mismatch`), amount of motion, still moving where the reference has settled, frame jumps (`frame_jump`, e.g. the last frames cutting to another background), the subject drifting across the frame, a reference drop-in we lack (reported only). Their numbers are in `segments.qc.measure`. Limits were calibrated on the Rays clone's accepted/rejected takes: after changing `MEASURE_LIMITS` run `npm run check:qc-calibration` (every take must be judged as the user judged it); `scripts/check-clip-measure.ts <runId>` prints the numbers for every take of any run. A check that errored is never a pass: the auto-fix checks it again and stops if it still cannot run.

**Autopilot (Settings › QC & auto-fix › Autopilot)** carries a run to the finished video with nobody watching: strict red (minor motion/camera/ending/hand/person findings count), no cutting of clips (freeFixes and warp are off in the Standard, and the QC agent has no cutting tool: the user banned both — a wrong clip is made again), switch to `fallbackVideo` (grok) after refusals, best take kept when a shot runs out of tries, frames approved and clips exported by itself, the export checked (lib/social/exportQc.ts: length, cuts, jumps, black, frozen, sound), then the "delivered" notice with what is still off (runs.qc_rounds.bestTakes / export). With autopilot on, the "wait for the user's go" rule below does not apply to that run — the owner gave it by turning autopilot on. Not automated yet: multi-size poster text overlays (the app's overlay is one centred block) and pasting a real patch cut-out over a garbled one.

**Nothing is redrawn or regenerated without the user.** The user's rule: QC
reports the faulty images and clips, and a new image or video is made only
after they approve it. The checks only report; the fixes are buttons the user
presses (Zoom out / Redraw frame at the frame review, Regenerate clip on the
run page, the editor's Regenerate). In this skill too: report and propose,
then wait for the user's go before any redraw or regeneration.

When you change what counts as a defect here, change `FRAME_QC_SYSTEM` /
`QC_SYSTEM` in `clipQc.ts` the same way. Calibrated on the accepted Valenzuela
run (cc5269cc: every frame and clip must come out ✓ or ⚠, never ✕) and the
49ers template run (fb0393d1: the patch drawn on the sleeve must be ✕). Veo's
shimmer inside a small patch and the post-added push-in are not severe.

## 1. Collect the material

```
npx tsx --env-file=.env.local .claude/skills/social-qc/scripts/qc.ts <runId> <outDir> [--shots=2,4]
```

Use the scratchpad for `<outDir>`. Find the run id from the editor URL
(`/editor/<runId>`), the run page, or `social_projects.run_id`.

It writes, per shot N:

| file | what it shows |
|---|---|
| `shotN-frames.jpg` | reference frame · our frame · (reference end · our end) · product photos the shot was drawn from |
| `shotN-clip.jpg` | top: reference at 6 moments of the shot; bottom: our clip at the same moments |
| `shotN-dense.jpg` / `shotN-ref-dense.jpg` | ours / the reference at 10 fps — glitches last 1–3 frames, sample frames miss them |
| `export-dense.jpg` | the exported video at 10 fps |
| `report.json` | timing, clip length, prompts, `post` edit, photos used, motion of reference vs ours |

Read every image you judge. Shots not yet made (no clip) only get the frames
sheet — that is the frame-review stage.

## 2. Frames (before the videos — this is where QC is cheapest)

For each `shotN-frames.jpg`, reference vs ours:

1. **Framing** — the product the same size and position in the frame; same crop
   (is the hem, the hanger, the edge of the table in frame in both?). ChatGPT
   drifts into close-ups about half the time.
2. **Proportions and drape** — a real full-size garment hanging or lying like the
   reference's. Boxy, short, stiff = "looks like a child's" — redraw.
3. **Side** — front vs back vs sleeve exactly as the reference shows. Close-ups
   must not mix front and back details.
4. **Lettering at full size, never from the sheets.** The sheets are ~220 px
   tiles: a plain number and an ornate special-edition one look alike there
   (a wrong-font front "34" passed both the automatic check and this review).
   Crop each name and number from the product photo and from our frame with
   ffmpeg, side by side at 400+ px, front and back separately, and compare
   the font: plain block / script / ornate (cut lines, inner shading), outline
   colours. Never apply a check's font suggestion without that comparison.
5. **Design, against the product photos, element by element** — name and number
   (spelling, font, colour, outline), team script/wordmark, every patch (design
   AND where it sits: chest vs sleeve, left vs right of the image), sleeve and
   hem trims, collar, buttons or none (NFL jerseys: none), maker and league logos.
   A detail the reference has but our product does not must be gone.
6. **Material** — lettering stitched (tackle twill, visible stitch edge) vs
   heat-pressed (flat) as the user stated; never decide this from the
   reference product.
7. **Hands, set, light** — same number of hands in the same places, same props
   and background, same light direction and colour.
8. **Clean** — no added text, captions, watermark, extra logo; not illustrated.

Any failure → propose a redraw (or Zoom out) to the user and wait for their go; do not approve the frames past it. A correct wide frame that is
only too wide can be cropped with ffmpeg instead of redrawn.

## 3. Clips

For each `shotN-clip.jpg` and the two dense sheets:

1. **Length** — `clipSeconds` equals `seconds` (±0.02 s). Short = a jump at the
   cut that the user feels ("hụt hẫng").
2. **Camera move** — compare `motionReference` vs `motionOurs`: zoom %, pan %,
   roll °, shake. Same direction, about the same amount (±⅓), same timing per
   quarter. A whole-frame number is unreliable when a hand or the product moves
   across the frame: then look at the sheets, and for a still camera with a
   moving product measure regions:
   `node .claude/skills/social-qc/scripts/region.mjs <video> <fromS> <toS> product:x0:y0:x1:y1 bg:x0:y0:x1:y1`
   (the background must read ~0 when `cameraFixed`).
   **Main action** — follow it moment by moment in both dense sheets: where it
   starts on the product, which way it goes, what it passes over, where it
   ends. Another start, path or direction is a fault to remake for, not a note
   (run 235085aa shot 1: the roller started on the left patch instead of the
   number and passed as "minor"). A prop that becomes another design than in
   our start frame (wooden handle → wire frame) is the same.
3. **Product stays the product** — scan the dense sheet frame by frame:
   lettering and numbers do not morph, the patch does not slide or redraw, the
   colours hold, no fabric melting at the hem or sleeve.
4. **Hands** — the reference's hands only: none added (Veo adds hands to
   close-ups), none lost, five fingers, no sped-up jitter; a stroke is soft and
   does not cover what the reference leaves visible (the patch).
5. **Physics** — fabric moves like fabric; a hanging jersey swings about the
   hook, not the whole frame floating.
6. **Ending** — the reference's end: hard cut vs fade (fade length from the
   reference), nothing glowing on black, no random dimming.
7. **Glitches** — 1–3-frame flashes, jumps, duplicated objects, Veo's
   end-of-clip wander.

## 4. The whole video (`export-dense.jpg`, `report.json → export`)

- Export length equals the reference; the export is newer than the last clip
  change (`exportedAt`), otherwise render again before judging.
- Cuts fall where the reference cuts; no black or frozen frames between shots.
- On-screen text: wording, line breaks, colour, position and timing as the
  reference.
- Sound: the reference's or the chosen music, to the end.

## 5. Report and fix

One line per shot: ✅ or ❌, what is wrong with the evidence (sheet + numbers),
the fix. Then the order to fix in. Fixes that worked before:

The `post.*` fixes are the shot's "✂ Clip edit (free)" panel (run page and
editor): cut again from the vendor's clip (`segments.rawVideoUrl`), previewed
before it is used. "Earlier clips" lists every clip the shot had, with
Restore — compare them before proposing another regeneration.

Each shot also shows what it has cost (clips, redraws, credits) and, after the
same problem three times, a warning to change the approach instead of
regenerating (lib/queue/shotCosts.ts). Shots the video model is known to break
(a hanging garment asked to turn, a clip squeezed more than 6×, "hand-held")
are flagged at the frame review, before the clip is paid for
(lib/social/veoRisks.ts) — add a risk there when a clone finds a new one.

| defect | fix |
|---|---|
| frame zoomed in / product too large | "Zoom out" (replica.ts zoomOutFrame: only the drawn image, told to step back) — the button at the frame review |
| wrong design detail / patch side | redraw with the photo that shows that side (template runs pick photos per shot) and the detail stated in the view |
| stitched vs printed wrong | state it (template form "Lettering"), redraw |
| hand added at the start of the clip | trim the raw clip with `post.fromS`, don't regenerate |
| clip wanders at the end | `post.toS` |
| camera too still vs reference | `post.pushIn` (fraction, eases in) — or regenerate with the measured move in the prompt |
| slowed stretch stutters | `post.interpolate` |
| fade missing | `post.fadeOutS` = the reference's fade |
| clip short by frames | re-fit (fitClipToShot caps by frame count); check `FIT_VERSION` |
| morphing lettering / melting fabric | regenerate the clip (Flow retries only "generation failed") |
| a hanging jersey that must turn a little spins 1–2 full turns | not a prompt problem (6 takes, Fast and Quality): restage as a hand turning the hanger front to back (start frame front, end frame back) |
| Flow "prominent people" refusal | names are removed before sending and one retry without capitalised words is automatic; if it still fails, look for a name in the motion |

Never "fix" by:
- replacing a detail shot with a Ken Burns still or toning motion down — the
  user rejected that as lifeless;
- fitting the Veo clip in real time instead of squeezing it — reverted;
- hand-building a pendulum or whole-frame float for the hanging shot — the
  accepted recipe is `cameraFixed` + the planner-style prompt;
- writing "hand-held" in a motion prompt (Veo adds hands);

Choices the user already made are not defects: the squeeze, shots they
approved even where they differ from the reference (say so once if the
numbers differ a lot, then leave it). The Veo watermark is painted over when
a Flow clip is saved (lib/render/veoWatermark.ts); a clip made before that
may still carry it — say so, it is not a reason to regenerate on its own.

## 6. After

New kind of mistake found → add it to the memory checklist
(`social-clone-checklist`) so the next clone checks it too.
