import path from 'node:path';
import { readJson, writeJson } from '../accounts/jsonFile';
import { accountLabel } from '../accounts/service';
import { profileDir } from '../browser/chrome';

/**
 * Notices sent outside the app (Telegram, a webhook) about account events
 * that need a person: a sign-in gone, a proxy down, every account of a kind
 * resting. Called by the account event log (lib/accounts/events.ts) for every
 * event it records; only the kinds turned on here go out, and the same
 * (kind, account) at most once an hour.
 *
 * Sent with the plain fetch — never through an account's proxy: these are the
 * user's own channels. The bot token and webhook URL are secrets: kept next
 * to the other stores (mode 0600), never sent back to the page in full, never
 * logged. Sending never throws and never holds a job up.
 */

export type AccountEventKind =
  | 'needs-login' // a sign-in or key is gone for good
  | 'rest' // an account rests after a refusal
  | 'strike' // three refusals in a minute: 15 min rest
  | 'switch' // a job moved to the next account
  | 'all-resting' // no account of a kind can take a job
  | 'proxy-down' // a proxy in use failed its check / a job could not go through it
  | 'ip-change' // a proxy in use changed its exit IP
  | 'pace' // an account reached its pace (hour/day cap)
  | 'success' // a job got through after the account had trouble
  | 'manual' // a person changed it (use again, on/off, proxy)
  // Videos (account = "run:<id>"):
  | 'frames-ready' // a video's frames wait for review
  | 'clips-ready' // a video's clips are made, the editor is open
  | 'video-ready' // a video was exported
  | 'run-failed' // a video stopped with an error
  | 'qc-stopped' // the auto-fix stopped at a limit (tries, budget, every approach tried)
  | 'qc-done' // the auto-fix made every frame and clip pass
  // API tokens (account = "token:<id>:alert|cap:<day>"):
  | 'api-token' // a token passed its paid-call alert level or hit its daily cap
  | 'backup-failed' // the database backup failed (or its copy to the second folder)
  // Channels (account = "channel:<key>", lib/channels/notices.ts; each sent once ever):
  | 'channel-ready' // a video tagged to one of our channels is ready to post
  | 'channel-outlier' // a competitor's scan found a new outlier
  | 'channel-digest' // the day's posts still to go out (once a day)
  // Schedules (account = "schedule:<run id>", lib/schedules/run.ts):
  | 'schedule-done' // a schedule ran and started or scanned something
  | 'schedule-problem' // a schedule failed, or was held back (over its cap, videos still waiting, the app was off)
  | 'schedule-pick'; // a clone schedule found outliers that wait for a person's pick

export interface AccountEvent {
  at: number;
  /** Account id (lib/accounts/health.ts), or a kind ("browser:flow") for kind-wide events. */
  account: string;
  kind: AccountEventKind;
  text: string;
}

export const EVENT_KINDS: AccountEventKind[] = [
  'needs-login',
  'all-resting',
  'proxy-down',
  'ip-change',
  'strike',
  'rest',
  'switch',
  'pace',
  'success',
  'manual',
  'frames-ready',
  'video-ready',
  'run-failed',
  'clips-ready',
  'qc-stopped',
  'qc-done',
  'api-token',
  'backup-failed',
  'channel-ready',
  'channel-outlier',
  'channel-digest',
  'schedule-pick',
  'schedule-problem',
  'schedule-done',
];

/** On unless turned off: the ones that need a person. */
export const DEFAULT_KINDS: Record<AccountEventKind, boolean> = {
  'needs-login': true,
  'all-resting': true,
  'proxy-down': true,
  'ip-change': true,
  strike: true,
  rest: false,
  switch: false,
  pace: false,
  success: false,
  manual: false,
  'frames-ready': true,
  'video-ready': true,
  'run-failed': true,
  'clips-ready': false,
  'qc-stopped': true,
  'qc-done': false,
  'api-token': true,
  'backup-failed': true,
  'channel-ready': true,
  'channel-outlier': true,
  'channel-digest': false,
  'schedule-pick': true,
  'schedule-problem': true,
  'schedule-done': false,
};

export interface NotifySettings {
  telegram: { token: string; chatId: string } | null;
  webhook: { url: string } | null;
  kinds: Record<AccountEventKind, boolean>;
}

interface NotifyState {
  /** "kind|account" → when it was last sent. */
  sent: Record<string, number>;
  lastSent: { at: number; text: string } | null;
  lastError: { at: number; error: string } | null;
}

const DEDUPE_MS = 60 * 60_000;
const TIMEOUT_MS = 10_000;

const root = () => path.dirname(profileDir('flow'));
const settingsFile = () => path.join(root(), 'notify-settings.json');
const stateFile = () => path.join(root(), 'notify-state.json');

export function readSettings(): NotifySettings {
  const s = readJson<Partial<NotifySettings>>(settingsFile(), () => ({}));
  return { telegram: s.telegram ?? null, webhook: s.webhook ?? null, kinds: { ...DEFAULT_KINDS, ...(s.kinds ?? {}) } };
}

function readState(): NotifyState {
  const s = readJson<Partial<NotifyState>>(stateFile(), () => ({}));
  return { sent: s.sent ?? {}, lastSent: s.lastSent ?? null, lastError: s.lastError ?? null };
}

function writeState(change: (s: NotifyState) => NotifyState): void {
  try {
    const next = change(readState());
    // Old dedupe entries are dropped as they expire.
    for (const [k, at] of Object.entries(next.sent)) if (Date.now() - at > DEDUPE_MS) delete next.sent[k];
    writeJson(stateFile(), next, 0o600);
  } catch {
    /* the notice state is not worth failing anything over */
  }
}

/** A secret, shown as its start and end only. */
function mask(s: string): string {
  if (s.length <= 10) return '•••';
  return `${s.slice(0, 6)}•••${s.slice(-4)}`;
}

/** Settings for the page: secrets masked. */
export function publicSettings() {
  const s = readSettings();
  const st = readState();
  return {
    telegram: s.telegram ? { token: mask(s.telegram.token), chatId: s.telegram.chatId } : null,
    webhook: s.webhook ? { url: maskUrl(s.webhook.url) } : null,
    kinds: s.kinds,
    lastSent: st.lastSent,
    lastError: st.lastError,
  };
}

function maskUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host}/•••`;
  } catch {
    return '•••';
  }
}

/**
 * Save settings. Empty token / chat id / URL keep what is saved; `clear*`
 * removes a channel.
 */
export function saveSettings(input: {
  telegramToken?: string;
  telegramChatId?: string;
  webhookUrl?: string;
  clearTelegram?: boolean;
  clearWebhook?: boolean;
  kinds?: Partial<Record<AccountEventKind, boolean>>;
}): void {
  const s = readSettings();
  if (input.clearTelegram) s.telegram = null;
  else if (input.telegramToken?.trim() || input.telegramChatId?.trim()) {
    const token = input.telegramToken?.trim() || s.telegram?.token || '';
    const chatId = input.telegramChatId?.trim() || s.telegram?.chatId || '';
    if (!/^\d+:[\w-]{20,}$/.test(token)) throw new Error('That does not look like a Telegram bot token (123456:ABC…).');
    if (!/^-?\d+$|^@\w+$/.test(chatId)) throw new Error('The chat id is a number (e.g. 123456789, or -100… for a group) or @channel.');
    s.telegram = { token, chatId };
  }
  if (input.clearWebhook) s.webhook = null;
  else if (input.webhookUrl?.trim()) {
    const url = input.webhookUrl.trim();
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error('The webhook is not a URL.');
    }
    if (!/^https?:$/.test(u.protocol)) throw new Error('The webhook must be an http(s) URL.');
    s.webhook = { url };
  }
  if (input.kinds) for (const k of EVENT_KINDS) if (typeof input.kinds[k] === 'boolean') s.kinds[k] = input.kinds[k]!;
  writeJson(settingsFile(), s, 0o600);
}

const ICON: Record<AccountEventKind, string> = {
  'needs-login': '🔑',
  'all-resting': '⛔',
  'proxy-down': '🌐',
  'ip-change': '🔀',
  strike: '⚠',
  rest: '⏸',
  switch: '↪',
  pace: '⏱',
  success: '✅',
  manual: '✎',
  'frames-ready': '🖼',
  'clips-ready': '🎞',
  'video-ready': '🎬',
  'run-failed': '❌',
  'qc-stopped': '🛑',
  'qc-done': '✔',
  'api-token': '💳',
  'backup-failed': '🗄',
  'channel-ready': '📣',
  'channel-outlier': '🔥',
  'channel-digest': '🗓',
  'schedule-done': '⏰',
  'schedule-problem': '⚠',
  'schedule-pick': '🔥',
};

/** The account in words: a kind ("browser:flow") or an account id. */
function who(account: string): string {
  if (account.startsWith('run:')) return 'Video';
  if (account.startsWith('token:')) return 'API token';
  if (account.startsWith('backup:')) return 'Backup';
  if (account.startsWith('channel:')) return 'Channels';
  if (account.startsWith('schedule:')) return 'Schedules';
  if (/^browser:[a-z]+$/.test(account)) return accountLabel(account).replace(/ #\d+$/, '');
  if (account === 'codex') return 'ChatGPT · direct';
  if (account === 'claude') return 'Claude · plan';
  if (account.startsWith('key:') && !/^key:[0-9a-f]{16}$/.test(account)) return `${account.slice(4)} API keys`;
  return accountLabel(account);
}

export function formatEvent(e: AccountEvent): string {
  return `${ICON[e.kind] ?? '•'} Creative Tool · ${who(e.account)}: ${e.text}`.slice(0, 900);
}

async function send(s: NotifySettings, text: string, event: AccountEvent | null): Promise<string[]> {
  const errors: string[] = [];
  const jobs: Promise<void>[] = [];
  if (s.telegram) {
    const base = process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org';
    const { token, chatId } = s.telegram;
    jobs.push(
      fetch(`${base}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
        .then(async (r) => {
          if (!r.ok) {
            const j = (await r.json().catch(() => null)) as { description?: string } | null;
            // 401/404: Telegram does not know the bot token; 400 "chat not found": the bot has no chat with that id.
            const why = r.status === 401 || r.status === 404 ? ' (the bot token is wrong)' : /chat not found/i.test(j?.description ?? '') ? ' (wrong chat id, or the chat never wrote to the bot)' : '';
            errors.push(`Telegram ${r.status}${j?.description ? `: ${j.description}` : ''}${why}`);
          }
        })
        .catch((err) => void errors.push(`Telegram: ${err instanceof Error ? err.message : String(err)}`)),
    );
  }
  if (s.webhook) {
    jobs.push(
      fetch(s.webhook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // text (Slack), content (Discord), and the event for anything else.
        body: JSON.stringify({ text, content: text, event }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
        .then((r) => void (r.ok ? null : errors.push(`Webhook ${r.status}`)))
        .catch((err) => void errors.push(`Webhook: ${err instanceof Error ? err.message : String(err)}`)),
    );
  }
  await Promise.all(jobs);
  // Never let a secret ride along in an error message.
  const scrub = (m: string) => (s.telegram ? m.split(s.telegram.token).join('•••') : m).split(s.webhook?.url ?? '\u0000').join('•••');
  return errors.map(scrub);
}

/** Send a notice for this event when it is one that needs a person. Never throws. */
export async function notifyEvent(event: AccountEvent): Promise<void> {
  try {
    const s = readSettings();
    if (!s.telegram && !s.webhook) return;
    if (!s.kinds[event.kind]) return;
    const key = `${event.kind}|${event.account}`;
    const last = readState().sent[key];
    if (last && Date.now() - last < DEDUPE_MS) return;
    // Claimed before sending, so the app and the worker do not both send it.
    writeState((st) => ({ ...st, sent: { ...st.sent, [key]: Date.now() } }));
    const text = formatEvent(event);
    const errors = await send(s, text, event);
    writeState((st) => ({
      ...st,
      lastSent: errors.length ? st.lastSent : { at: Date.now(), text },
      lastError: errors.length ? { at: Date.now(), error: errors.join('; ').slice(0, 300) } : st.lastError,
    }));
  } catch {
    /* a notice must never fail a job */
  }
}

/** "Send test": goes out now, no dedupe; the result is returned. */
export async function sendTest(): Promise<{ ok: boolean; error: string | null }> {
  const s = readSettings();
  if (!s.telegram && !s.webhook) return { ok: false, error: 'Set Telegram or a webhook first.' };
  const text = '✅ Creative Tool · notices reach this chat. You will hear here when an account needs you.';
  const errors = await send(s, text, null);
  writeState((st) => ({
    ...st,
    lastSent: errors.length ? st.lastSent : { at: Date.now(), text },
    lastError: errors.length ? { at: Date.now(), error: errors.join('; ').slice(0, 300) } : null,
  }));
  return { ok: !errors.length, error: errors.length ? errors.join('; ') : null };
}
