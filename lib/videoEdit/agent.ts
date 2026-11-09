import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import * as credits from '../db/credits';
import { CAPTION_PRESETS } from '../domain/captions';
import { currentPriceSheet } from '../domain/priceSheet';
import type { AgentKit, KitTool, ToolImage } from '../flo/kit';
import type { ToolContext } from '../flo/tools';
import { sendTelegramVideo } from '../notify/telegramVideo';
import { editVideo } from '../providers/fal';
import { run as ffmpeg } from '../render/ffmpeg';
import { renderRun } from '../render/render';
import { localPath, persistRemote, save } from '../storage';
import { buildRun, cutShot, shotSeconds, stillOf } from './build';
import { cleanAreas, eraseEstimate, markedStill, minutes } from './erase';
import { changeState, loadEdit, newShotId, undoLast } from './project';
import type { EditShot, EditState } from './types';

/**
 * The video editor agent: chat edits of one uploaded video (Edit video page).
 *
 * Every tool works on the edit's state (lib/videoEdit/types.ts) — never on the
 * source file — and every change can be undone. Free edits are ffmpeg on this
 * machine; the one paid edit (ai_edit_shot) goes to Kling O1 video edit on fal,
 * charged per second and refunded when it fails. The route rebuilds and renders
 * a preview once the turn ends if anything changed (`changed`).
 */

/** Kling O1 edit, USD per second of video (fal's price); credits are USD × the price sheet's markup. */
const AI_EDIT_USD_PER_S = Number(process.env.FAL_VIDEO_EDIT_USD ?? 0.168);
/** The edit model takes 3–10 s of video. */
const AI_MIN_S = 3;
const AI_MAX_S = 10;

const fmt = (n: number) => n.toFixed(2);

/** The edit as the model reads it: one line per shot, positions from 1. */
export function describe(state: EditState): string {
  const total = state.shots.reduce((n, s) => n + shotSeconds(s), 0);
  const lines: string[] = [
    `Video ${state.width}x${state.height} (${state.aspectRatio}), ${fmt(total)} s now (source ${fmt(state.durationS)} s), ${state.shots.length} shots.`,
    `Captions from the spoken words: ${state.captions.on ? `on (${state.captions.preset ?? CAPTION_PRESETS[0].id})` : 'off'}. Original sound: ${state.hasAudio ? `${Math.round(state.audio.volume * 100)}%` : 'none (silent source)'}.`,
    state.words.length ? '' : 'No spoken words were found in the source.',
    state.erase?.length
      ? `Erased from every shot: ${state.erase.map((a, k) => `area ${k + 1} (x ${a.x}, y ${a.y}, w ${a.w}, h ${a.h})`).join('; ')}.`
      : '',
  ].filter(Boolean);
  let t = 0;
  for (const [i, s] of state.shots.entries()) {
    const len = shotSeconds(s);
    const said = state.words
      .filter((w) => (w.start + w.end) / 2 >= s.from && (w.start + w.end) / 2 < s.to)
      .map((w) => w.word)
      .join(' ');
    const notes = [
      s.speed !== 1 ? `speed ${s.speed}×` : '',
      s.zoom ? `zoomed to hide ${s.zoom.band} ${Math.round(s.zoom.amount * 100)}%` : '',
      s.text ? `text "${s.text.text}" (${s.text.position}, ${s.text.size})` : '',
      s.ai ? `AI edit: "${s.ai.prompt}"` : '',
    ].filter(Boolean);
    lines.push(
      `#${i + 1}  ${fmt(t)}–${fmt(t + len)} s (${fmt(len)} s) · source ${fmt(s.from)}–${fmt(s.to)}${notes.length ? ` · ${notes.join(' · ')}` : ''}${said ? ` · says: "${said}"` : ''}`,
    );
    t += len;
  }
  return lines.join('\n');
}

/** A shot by its position (1-based), or a clear error naming the range. */
function at(state: EditState, n: unknown): { shot: EditShot; i: number } {
  const i = Number(n) - 1;
  if (!Number.isInteger(i) || i < 0 || i >= state.shots.length) throw new Error(`There is no shot #${n}: shots are #1–#${state.shots.length}.`);
  return { shot: state.shots[i], i };
}

/** Positions → indexes; an empty list means every shot. */
function pick(state: EditState, list: unknown): number[] {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return state.shots.map((_, i) => i);
  return [...new Set(arr.map((n) => at(state, n).i))];
}

async function strip(state: EditState, shot: EditShot, which: ('start' | 'mid' | 'end')[]): Promise<ToolImage> {
  const clip = await cutShot(state, shot);
  const stills = await Promise.all(which.map((w) => stillOf(clip, w, 300)));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-strip-'));
  try {
    const out = path.join(dir, 's.jpg');
    const inputs = stills.flatMap((u) => ['-i', localPath(u)!]);
    const filter = stills.length > 1 ? `${stills.map((_, k) => `[${k}]scale=300:-2,setsar=1[v${k}]`).join(';')};${stills.map((_, k) => `[v${k}]`).join('')}hstack=${stills.length}` : 'scale=300:-2';
    await ffmpeg([...inputs, stills.length > 1 ? '-filter_complex' : '-vf', filter, '-frames:v', '1', '-q:v', '4', out]);
    return { mediaType: 'image/jpeg', data: (await readFile(out)).toString('base64') };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function videoEditKit(args: { editId: string; brandId: string }): AgentKit & { changed: () => boolean } {
  const { editId, brandId } = args;
  let changed = false;
  const state = async () => {
    const p = await loadEdit(editId);
    if (!p?.state) throw new Error('This edit has no video yet.');
    return p.state;
  };
  /** A change, then the timeline as it now stands (positions may have moved). */
  const edit = async (what: string, change: (s: EditState) => void) => {
    const next = await changeState(editId, what, change);
    changed = true;
    return `Done: ${what}.\n\n${describe(next)}`;
  };
  const prices = currentPriceSheet();
  const perSecond = Math.round(AI_EDIT_USD_PER_S * prices.markup * 1000) / 1000;

  const tools: Record<string, KitTool> = {
    show_timeline: {
      description: 'The edit as it stands: every shot with its position (#1…), timing, speed, zoom, text, AI edit and the words spoken in it; captions and sound settings. Call it first, and whenever positions may have changed.',
      shape: {},
      label: () => 'Reading the timeline…',
      run: async () => describe(await state()),
    },

    look_at_shots: {
      description: 'See shots as they now look (after every edit): for each, a strip of its first, middle and last frame. Look before judging what is in a shot, and after a visual change (zoom, AI edit) to check it.',
      shape: {
        shots: z.array(z.number().int()).describe('Positions, from 1. At most 8; empty = the first 8.'),
      },
      label: (i) => `Looking at shot${(i.shots as number[])?.length === 1 ? '' : 's'} ${((i.shots as number[]) ?? []).map((n) => `#${n}`).join(', ') || '#1–#8'}…`,
      run: async (input) => {
        const s = await state();
        const idx = pick(s, input.shots).slice(0, 8);
        const images: ToolImage[] = [];
        for (const i of idx) images.push(await strip(s, s.shots[i], ['start', 'mid', 'end']));
        return { text: `Strips (first | middle | last frame) of ${idx.map((i) => `#${i + 1}`).join(', ')}, in that order.`, images };
      },
    },

    delete_shots: {
      description: 'Remove shots from the edit (their picture and sound). Free; undo brings them back.',
      shape: { shots: z.array(z.number().int()).min(1).describe('Positions to remove, from 1.') },
      label: (i) => `Removing ${((i.shots as number[]) ?? []).map((n) => `#${n}`).join(', ')}…`,
      run: async (input) => {
        const s = await state();
        const drop = new Set(pick(s, input.shots));
        return edit(`removed shot${drop.size > 1 ? 's' : ''} ${[...drop].map((i) => `#${i + 1}`).join(', ')}`, (st) => {
          st.shots = st.shots.filter((_, i) => !drop.has(i));
        });
      },
    },

    move_shot: {
      description: 'Move one shot to another position in the order. Free.',
      shape: { shot: z.number().int().describe('Its position now, from 1.'), to: z.number().int().describe('The position it should have after the move, from 1.') },
      label: (i) => `Moving #${i.shot} to #${i.to}…`,
      run: async (input) => {
        const s = await state();
        const { i } = at(s, input.shot);
        const to = Math.min(Math.max(1, Number(input.to)), s.shots.length) - 1;
        return edit(`moved shot #${i + 1} to #${to + 1}`, (st) => {
          const [moved] = st.shots.splice(i, 1);
          st.shots.splice(to, 0, moved);
        });
      },
    },

    trim_shot: {
      description: 'Keep only part of one shot. Times are seconds into the shot as it plays now (0 = its first frame). Free.',
      shape: {
        shot: z.number().int().describe('Position, from 1.'),
        keep_from: z.number().min(0).describe('Seconds into the shot where it should start.'),
        keep_to: z.number().describe('Seconds into the shot where it should end.'),
      },
      label: (i) => `Trimming #${i.shot}…`,
      run: async (input) => {
        const s = await state();
        const { shot, i } = at(s, input.shot);
        const len = shotSeconds(shot);
        const a = Math.max(0, Number(input.keep_from));
        const b = Math.min(len, Number(input.keep_to));
        if (!(b - a >= 0.1)) throw new Error(`Keep at least 0.1 s: shot #${i + 1} plays ${fmt(len)} s.`);
        return edit(`trimmed shot #${i + 1} to ${fmt(a)}–${fmt(b)} s of it`, (st) => {
          const x = st.shots[i];
          const from = x.from + a * x.speed;
          const to = x.from + b * x.speed;
          x.from = +from.toFixed(3);
          x.to = +to.toFixed(3);
        });
      },
    },

    split_shot: {
      description: 'Cut one shot in two at a moment (seconds into the shot as it plays now). Free. The two halves can then be moved, removed or changed on their own.',
      shape: { shot: z.number().int().describe('Position, from 1.'), at_s: z.number().describe('Seconds into the shot.') },
      label: (i) => `Splitting #${i.shot}…`,
      run: async (input) => {
        const s = await state();
        const { shot, i } = at(s, input.shot);
        const len = shotSeconds(shot);
        const t = Number(input.at_s);
        if (!(t >= 0.1 && t <= len - 0.1)) throw new Error(`Split inside the shot: #${i + 1} plays ${fmt(len)} s.`);
        return edit(`split shot #${i + 1} at ${fmt(t)} s`, (st) => {
          const x = st.shots[i];
          const cut = +(x.from + t * x.speed).toFixed(3);
          st.shots.splice(i, 1, { ...x, to: cut }, { ...structuredClone(x), id: newShotId(), from: cut });
        });
      },
    },

    set_speed: {
      description: 'Play shots faster or slower (picture and sound together). 1 = normal, 0.5 = half speed, 2 = double. Free.',
      shape: {
        shots: z.array(z.number().int()).describe('Positions; empty = every shot.'),
        speed: z.number().min(0.25).max(4),
      },
      label: (i) => `Setting speed ${i.speed}×…`,
      run: async (input) => {
        const s = await state();
        const idx = new Set(pick(s, input.shots));
        const speed = Math.round(Number(input.speed) * 100) / 100;
        return edit(`speed ${speed}× on ${idx.size === s.shots.length ? 'every shot' : [...idx].map((i) => `#${i + 1}`).join(', ')}`, (st) => {
          st.shots.forEach((x, i) => idx.has(i) && (x.speed = speed));
        });
      },
    },

    hide_burned_text: {
      description:
        'Push text that is burned into the picture (captions, titles, logos along an edge) out of the frame by zooming in slightly, keeping the frame shape. band = where the text sits; amount = how much of the frame height it covers (0.05–0.35). amount 0 removes the zoom. Free. Look at the shots first to measure, and after to check.',
      shape: {
        shots: z.array(z.number().int()).describe('Positions; empty = every shot.'),
        band: z.enum(['top', 'bottom', 'both']),
        amount: z.number().min(0).max(0.35),
      },
      label: () => 'Hiding burned-in text…',
      run: async (input) => {
        const s = await state();
        const idx = new Set(pick(s, input.shots));
        const amount = Number(input.amount);
        return edit(amount > 0 ? `zoomed ${Math.round(amount * 100)}% to hide ${input.band} text` : 'removed the zoom', (st) => {
          st.shots.forEach((x, i) => {
            if (!idx.has(i)) return;
            x.zoom = amount > 0 ? { band: input.band as 'top' | 'bottom' | 'both', amount } : null;
          });
        });
      },
    },

    erase_areas: {
      description:
        'Erase small things from the picture of every shot — a logo or watermark of the user\'s own brand, a date stamp, a stray object — by drawing boxes over them; an AI model (LaMa, on this machine, free) paints in what should be behind, frame by frame. ' +
        'Boxes are fractions (0–1) of the frame: x, y = top-left corner, w, h = size. Measure first: call with check_only true (and your guess, or no areas) to get a still with grid lines every 10 % (yellow = 50 %) and your boxes in red; adjust until each box covers its thing with a small margin, then call without check_only. ' +
        'areas replaces the current list; an empty list without check_only removes the erasing. SLOW: about 2 s per frame of the edit (30 frames per second of video), faster when the picture around the box stands still — say how long before starting. ',
      shape: {
        areas: z
          .array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }))
          .describe('Boxes as fractions of the frame (0–1). At most 6, each at most 60 % of the width/height.'),
        check_only: z.boolean().optional().describe('true = only show the still with the grid and these boxes; change nothing.'),
        shot: z.number().int().optional().describe('Which shot to show the still from (position, from 1). Default 1.'),
      },
      label: (i) => (i.check_only ? 'Measuring the area to erase…' : (i.areas as unknown[])?.length ? 'Setting the areas to erase…' : 'Removing the erasing…'),
      run: async (input) => {
        const s = await state();
        const areas = cleanAreas(input.areas);
        const { shot } = at(s, input.shot ?? 1);
        const t = (shot.from + shot.to) / 2;
        const image: ToolImage = { mediaType: 'image/jpeg', data: await markedStill(s, t, areas) };
        if (input.check_only) {
          return { text: `Source frame at ${fmt(t)} s (shot #${at(s, input.shot ?? 1).i + 1}) with grid lines every 10 % and ${areas.length || 'no'} box${areas.length === 1 ? '' : 'es'} in red. Nothing changed.`, images: [image] };
        }
        const result = await edit(areas.length ? `erasing ${areas.length} area${areas.length > 1 ? 's' : ''}` : 'removed the erasing', (st) => {
          st.erase = areas.map((a) => ({ id: newShotId(), ...a }));
        });
        const est = eraseEstimate({ ...s, erase: areas.map((a) => ({ id: '', ...a })) });
        return {
          text: areas.length
            ? `${result}\n\nThe preview is rebuilt after this reply; erasing every shot takes up to about ${minutes(est)} (less on still shots, cached after). Look at the shots after to check it.`
            : result,
          images: areas.length ? [image] : [],
        };
      },
    },

    set_text: {
      description: 'Put words on screen over one shot (for its whole length), or remove them with an empty text. Rendered by the app in a clean social style, never by an AI model, so spelling is exact. Free.',
      shape: {
        shot: z.number().int().describe('Position, from 1.'),
        text: z.string().describe('The words, \\n for a new line. Empty = remove the text.'),
        position: z.enum(['top', 'middle', 'bottom']).optional(),
        size: z.enum(['small', 'medium', 'large']).optional(),
      },
      label: (i) => (String(i.text ?? '').trim() ? `Writing text on #${i.shot}…` : `Removing the text on #${i.shot}…`),
      run: async (input) => {
        const s = await state();
        const { i } = at(s, input.shot);
        const text = String(input.text ?? '').replace(/\\n/g, '\n').trim();
        return edit(text ? `text on shot #${i + 1}: "${text}"` : `removed the text on shot #${i + 1}`, (st) => {
          st.shots[i].text = text ? { text, position: (input.position as 'top' | 'middle' | 'bottom') ?? 'bottom', size: (input.size as 'small' | 'medium' | 'large') ?? 'medium' } : null;
        });
      },
    },

    set_captions: {
      description: `Captions that follow the spoken words, word by word. Styles: ${CAPTION_PRESETS.map((p) => `${p.id} (${p.name})`).join(', ')}. Only possible when the source has speech. Free.`,
      shape: { on: z.boolean(), style: z.enum(CAPTION_PRESETS.map((p) => p.id) as [string, ...string[]]).optional() },
      label: (i) => (i.on ? 'Turning captions on…' : 'Turning captions off…'),
      run: async (input) => {
        const s = await state();
        if (input.on && !s.words.length) throw new Error('No spoken words were found in this video, so there is nothing to caption. Use set_text for words on screen.');
        return edit(input.on ? `captions on (${input.style ?? s.captions.preset ?? CAPTION_PRESETS[0].id})` : 'captions off', (st) => {
          st.captions = { on: Boolean(input.on), preset: (input.style as string) ?? st.captions.preset };
        });
      },
    },

    set_sound: {
      description: "Level of the video's own sound: 1 = as recorded, 0 = muted. Free.",
      shape: { volume: z.number().min(0).max(2) },
      label: (i) => (Number(i.volume) === 0 ? 'Muting the sound…' : 'Setting the sound level…'),
      run: async (input) => {
        const v = Math.round(Number(input.volume) * 100) / 100;
        return edit(v === 0 ? 'sound muted' : `sound at ${Math.round(v * 100)}%`, (st) => {
          st.audio.volume = v;
        });
      },
    },

    ai_edit_shot: {
      description:
        `Change what is IN one shot with an AI video edit (Kling O1): same motion, timing and camera, with the change described — e.g. "make the wooden table white marble", "change her sweater to red", "remove the cup on the left". ` +
        `PAID: about ${perSecond} credits per second of the shot (a shot under ${AI_MIN_S} s is billed as ${AI_MIN_S} s; at most ${AI_MAX_S} s — split a longer shot first). ` +
        'Say the cost and get a yes before calling it, unless the user already asked for exactly this change knowing it costs. Takes 1–3 minutes. Look at the result after.',
      shape: {
        shot: z.number().int().describe('Position, from 1.'),
        instruction: z.string().describe('In English: what to change and what must stay exactly the same.'),
      },
      label: (i) => `AI-editing shot #${i.shot}…`,
      run: async (input, ctx: ToolContext) => {
        if (ctx.signal?.aborted) throw new Error('Stopped before this ran: nothing was charged.');
        const s = await state();
        const { shot, i } = at(s, input.shot);
        const span = shot.to - shot.from;
        if (span > AI_MAX_S) throw new Error(`Shot #${i + 1} covers ${fmt(span)} s of source; the AI edit takes at most ${AI_MAX_S} s. Split it first.`);
        // Only the shot's own footage: a neighbouring shot in the clip makes the model blend the two
        // scenes. A shot under AI_MIN_S is held on its last frame up to it; the shot uses its own stretch.
        const sent = Math.max(span, AI_MIN_S);
        const aiFrom = shot.from;
        const aiTo = shot.to;
        const cost = Math.round(sent * perSecond * 1000) / 1000;
        const instruction = String(input.instruction).trim();
        const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-ai-'));
        try {
          const part = path.join(dir, 'part.mp4');
          await ffmpeg([
            '-ss', aiFrom.toFixed(3), '-t', span.toFixed(3), '-i', localPath(s.sourceUrl)!,
            '-vf', `tpad=stop_mode=clone:stop_duration=${Math.max(0, sent - span + 0.05).toFixed(3)},trim=duration=${sent.toFixed(3)}`,
            '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', part,
          ]);
          await credits.spend({ brandId, amount: cost, reason: 'video edit: AI edit of a shot' });
          let url: string;
          try {
            const out = await editVideo({ videoFile: part, prompt: instruction, element: null, keepAudio: false });
            url = await persistRemote(out.videoUrl, 'mp4');
          } catch (err) {
            await credits.grant({ brandId, amount: cost, reason: 'refund: video edit AI edit failed' }).catch(() => {});
            throw err;
          }
          const saved = localPath(url) ? url : (await save({ data: await readFile(part), ext: 'mp4', key: `edit-ai-fallback|${Date.now()}` })).url;
          const id = shot.id;
          const result = await edit(`AI edit of shot #${i + 1}: "${instruction}" (${cost} credits)`, (st) => {
            const x = st.shots.find((y) => y.id === id);
            if (x) x.ai = { url: saved, prompt: instruction, aiFrom: +aiFrom.toFixed(3), aiTo: +aiTo.toFixed(3), at: new Date().toISOString() };
          });
          return `${result}\n\nLook at shot #${i + 1} to check the edit before telling the user it is done.`;
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    },

    undo_ai_edit: {
      description: "Put a shot back to the original footage (drops its AI edit; the credits are not returned). Free.",
      shape: { shot: z.number().int() },
      label: (i) => `Restoring the original footage of #${i.shot}…`,
      run: async (input) => {
        const s = await state();
        const { i } = at(s, input.shot);
        if (!s.shots[i].ai) throw new Error(`Shot #${i + 1} has no AI edit.`);
        return edit(`original footage back on shot #${i + 1}`, (st) => {
          st.shots[i].ai = null;
        });
      },
    },

    undo: {
      description: 'Undo the last change (one step; call again for more).',
      shape: {},
      label: () => 'Undoing the last change…',
      run: async () => {
        const what = await undoLast(editId);
        if (!what) return 'There is nothing to undo.';
        changed = true;
        return `Undid: ${what}.\n\n${describe(await state())}`;
      },
    },

    export_video: {
      description: 'Render the final video file (MP4) of the edit as it stands. Free. Call it when the user wants the finished video or to send it.',
      shape: {},
      label: () => 'Rendering the video…',
      run: async () => {
        const { runId } = await buildRun(editId);
        const r = await renderRun(runId);
        changed = true;
        return `Rendered: ${r.url} (${fmt(r.durationS)} s, ${r.aspectRatio}). The page shows it; it can be downloaded there.`;
      },
    },

    send_to_telegram: {
      description: 'Render the edit and send the video to the Telegram chat set up in Settings › Notifications.',
      shape: { caption: z.string().optional().describe('A short caption.') },
      label: () => 'Sending the video to Telegram…',
      run: async (input) => {
        const s = await state();
        const { runId } = await buildRun(editId);
        const r = await renderRun(runId);
        const thumb = await stillOf(r.url, 'mid', 320);
        const big = s.aspectRatio === '16:9' ? { width: 1920, height: 1080 } : s.aspectRatio === '1:1' ? { width: 1080, height: 1080 } : { width: 1080, height: 1920 };
        const sent = await sendTelegramVideo({ videoUrl: r.url, thumbUrl: thumb, ...big, caption: input.caption ? String(input.caption) : undefined });
        changed = true;
        return `Sent to ${sent.chat} (message ${sent.messageId}).`;
      },
    },
  };

  return {
    server: 'videoedit',
    noun: 'The video editor',
    maxIterations: 20,
    tools,
    changed: () => changed,
    system: `
You are the video editor inside an ad production tool. The user uploaded one video and edits it by chatting with you. You change the edit with your tools; the page shows a fresh preview after each of your replies.

How the edit works
- The uploaded file never changes. The edit is a list of shots (where the picture cuts), each a stretch of the source with what was done to it. Positions start at #1 and change when shots are removed, moved or split — every tool that changes the edit answers with the new list; use the positions from the latest list.
- Start a conversation with show_timeline. Look at shots (look_at_shots) before saying what is in them or choosing which to change — never guess the content from timings.
- Free edits (cut, move, trim, split, speed, hide burned-in text, on-screen text, captions, sound) happen at once. Every change can be undone (undo).
- Changing what is IN the picture (a table's colour, clothing, an object) needs ai_edit_shot, which costs credits: tell the user which shots and the price, and wait for a yes, unless they already asked for exactly that knowing it costs. After an AI edit, look at the shot and say honestly if it came out wrong.
- Words on screen go through set_text (rendered exactly by the app). Captions follow the spoken words and need speech in the source.
- To get rid of text burned into the video, hide_burned_text zooms it out of the frame; look at the shots first to judge how much of the height the text takes (amount), and after to check it is gone and nothing important was cut.
- To remove a small thing that zooming cannot reach (a logo in a corner, a date stamp, an object), erase_areas paints it out: measure with check_only first, tell the user it is slow (the tool gives the time), then set it. It is free.

How you talk
- Reply in the user's language (usually Vietnamese), short and plain: what you changed, by shot, and anything you could not do.
- Do several changes in one turn when asked; do not ask permission for free edits the user requested.
- When asked for the finished video, use export_video (or send_to_telegram when they want it sent).
`.trim(),
  };
}
