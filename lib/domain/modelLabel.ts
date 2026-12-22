/**
 * What to call the image model on screen.
 *
 * A run stores the model that actually drew its frames (runs.imageModel,
 * recorded when the images stage starts). The page must use that and nothing
 * else: the pair of labels it replaced read `imageProvider === 'openai' ? … :
 * 'Nano Banana'`, so a run that left the choice to the environment — null, the
 * common case — was captioned "Nano Banana images" whatever had drawn it. With
 * IMAGE_PROVIDER=openai the Astros run was labelled Nano Banana while every
 * frame came from gpt-image-2.5-sunburst.
 */

/** Model ids whose own name is not what anyone calls them. */
const FRIENDLY: Record<string, string> = {
  'fal-ai/nano-banana': 'Nano Banana',
  'fal-ai/nano-banana/edit': 'Nano Banana',
  'fal-ai/nano-banana-pro/edit': 'Nano Banana Pro',
  'mock-image': 'Mock images',
  'mock-video': 'Mock clips',
};

/**
 * The model name for a run, or null when it cannot be known. Older runs predate
 * the recording: a wizard choice still says which vendor drew them, but a run
 * that followed the environment's default cannot be resolved today — the
 * default may have changed since — and a guess is the bug this replaces.
 */
export function imageModelLabel(run: { imageModel?: string | null; imageProvider?: string | null }): string | null {
  return label(run.imageModel, run.imageProvider);
}

/** The same for the clips: runs.videoModel, else the run's choice (runs.videoProvider). */
export function videoModelLabel(run: { videoModel?: string | null; videoProvider?: string | null }): string | null {
  return label(run.videoModel, run.videoProvider);
}

/** Wizard choices whose vendor name is all an old run can say. */
const VENDOR: Record<string, string> = {
  openai: 'OpenAI',
  flow: 'Google Flow',
  chatgpt: 'ChatGPT Images',
  grok: 'Grok API',
  grokweb: 'Grok · browser',
  fal: 'fal',
  flowapi: 'Google Flow API',
  gemini: 'Gemini API',
};

function label(recorded?: string | null, choice?: string | null): string | null {
  // Providers name themselves "vendor:model" (lib/providers), and wizard
  // choices are "vendor" or "vendor:model": the model is the part that
  // identifies what made the frame or clip.
  const named = recorded?.trim() || (choice?.includes(':') ? choice : null);
  if (named) {
    const model = named.slice(named.indexOf(':') + 1);
    return FRIENDLY[model] ?? model;
  }
  return choice ? (VENDOR[choice] ?? choice) : null;
}

/**
 * The run's model as a model picker names it ("ChatGPT Images · direct", not
 * "gpt-5.6-luna"), for the picker's "This run's model" line. Recorded names are
 * "vendor:model": an option is that exact id ("flow:Nano Banana 2.1") or the
 * vendor alone ("codex", "grok"). Null when no option matches.
 */
export function pickerModelLabel(
  options: { id: string; label: string }[] | undefined,
  recorded?: string | null,
  choice?: string | null,
): string | null {
  const name = recorded?.trim() || choice?.trim();
  if (!name || !options) return null;
  const vendor = name.split(':')[0];
  return (options.find((o) => o.id === name) ?? options.find((o) => o.id === vendor))?.label ?? null;
}
