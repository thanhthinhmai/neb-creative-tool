'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { SKILLS, type Skill } from '@/lib/flo/skills';
import { CREATE_MODES } from '@/lib/flo/create';
import { FLO_MODELS, DEFAULT_MODEL, normaliseModel } from '@/lib/flo/models';
import { Badge, Button, IconButton, Input, Menu, Modal, Notice, Select, Spinner, confirmDialog, toast } from '@/components/ui';
import { Markdown } from './Markdown';
import { DocViewer } from './DocViewer';

interface Conversation {
  id: string;
  title: string;
  model: string;
  updatedAt: string;
}

interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: { type: string; text?: string }[];
  activity: { label: string }[];
  skill: string | null;
  createdAt?: string;
}

interface Artifact {
  id: string;
  kind: string;
  title: string;
  mediaUrl: string | null;
  createdAt: string;
}

interface Status {
  backend: 'plan' | 'api' | 'mock' | null;
  ready: boolean;
  message: string | null;
  context: { brief: boolean; documents: number; projects: number };
}

const textOf = (m: StoredMessage) =>
  m.content
    .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
    .join('')
    .trim();

/** "2 min ago", "Tue", "12 Oct". */
function when(iso: string): string {
  const t = new Date(iso).getTime();
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m} min`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h`;
  if (m < 60 * 24 * 6) return new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

const BACKEND_LABEL = { plan: 'Claude plan', api: 'Claude API', mock: 'Mock' } as const;

export function FloChat() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  // Phone: the chat list opens as a sheet.
  const [chatsOpen, setChatsOpen] = useState(false);

  const [input, setInput] = useState('');
  const [model, setModel] = useState<string>(DEFAULT_MODEL);
  const [createMode, setCreateMode] = useState<string | null>(null);
  const [skill, setSkill] = useState<Skill | null>(null);
  const [menu, setMenu] = useState<'create' | 'skills' | 'context' | null>(null);
  const [skillQuery, setSkillQuery] = useState('');

  const [streamText, setStreamText] = useState('');
  const [streamActivity, setStreamActivity] = useState<{ label: string }[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mockNotice, setMockNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // The chat a running reply belongs to: its thread is not reloaded mid-stream.
  const streamingRef = useRef(false);
  // The chat of the running reply, for Stop.
  const runningChatRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    const res = await fetch('/api/flo/conversations', { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return;
    const j = await res.json();
    setConversations(j.conversations ?? []);
  }, []);

  const loadThread = useCallback(async (id: string) => {
    const res = await fetch(`/api/flo/conversations/${id}`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) {
      if (res?.status === 404) {
        setActiveId(null);
        setMessages([]);
        setArtifacts([]);
      }
      return;
    }
    const j = await res.json();
    setMessages(j.messages ?? []);
    setArtifacts(j.artifacts ?? []);
    setModel(normaliseModel(j.conversation?.model));
  }, []);

  const loadStatus = useCallback(async () => {
    const res = await fetch('/api/flo/status', { cache: 'no-store' }).catch(() => null);
    if (res?.ok) setStatus(await res.json());
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      fetch('/api/flo/conversations', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/flo/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([list, st]) => {
        if (!alive) return;
        if (list) setConversations(list.conversations ?? []);
        if (st) setStatus(st);
        // A new chat starts on the model chosen in Settings; an opened chat keeps its own.
        if (st?.defaultModel) setModel((m) => (m === DEFAULT_MODEL ? normaliseModel(st.defaultModel) : m));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Open a chat (its thread loads), or start a new one (empty).
  const openChat = useCallback(
    (id: string | null) => {
      setActiveId(id);
      if (id) void loadThread(id);
      else {
        setMessages([]);
        setArtifacts([]);
      }
    },
    [loadThread],
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamText, streamActivity]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    if (!q) return SKILLS;
    return SKILLS.filter((s) => s.name.toLowerCase().includes(q) || s.slash.includes(q) || s.blurb.toLowerCase().includes(q));
  }, [skillQuery]);

  const shownChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? conversations.filter((c) => (c.title || '').toLowerCase().includes(q)) : conversations;
  }, [conversations, search]);

  // What each reply made: the documents saved between the message before it and the reply itself.
  const artifactsFor = useCallback(
    (index: number) => {
      const m = messages[index];
      if (m.role !== 'assistant' || !m.createdAt) return [];
      const end = new Date(m.createdAt).getTime() + 2000;
      const start = index > 0 && messages[index - 1].createdAt ? new Date(messages[index - 1].createdAt!).getTime() - 2000 : 0;
      return artifacts.filter((a) => {
        const t = new Date(a.createdAt).getTime();
        return t >= start && t <= end;
      });
    },
    [messages, artifacts],
  );

  const last = messages[messages.length - 1];
  const unanswered = !streaming && last?.role === 'user';

  async function send(opts?: { retryText?: string }) {
    const text = (opts?.retryText ?? input).trim();
    if (!text || streaming) return;
    const retry = Boolean(opts?.retryText);

    if (!retry) setInput('');
    setError(null);
    setStreamText('');
    setStreamActivity([]);
    setMockNotice(null);
    setStreaming(true);
    streamingRef.current = true;
    setMenu(null);

    if (!retry)
      setMessages((m) => [...m, { id: `local-${Date.now()}`, role: 'user', content: [{ type: 'text', text }], activity: [], skill: skill?.id ?? null }]);

    const controller = new AbortController();
    abortRef.current = controller;
    let chatId: string | null = activeId;
    runningChatRef.current = activeId;
    let gotText = false;

    try {
      const res = await fetch('/api/flo/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversationId: activeId, message: text, skill: skill?.id ?? null, createMode, model, retry }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          let event: { type: string; [k: string]: unknown };
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (event.type === 'conversation') {
            // Known at once, so Stop on a new chat does not lose it.
            chatId = String(event.id);
            runningChatRef.current = chatId;
            if (chatId !== activeId) setActiveId(chatId);
          } else if (event.type === 'activity') setStreamActivity((a) => [...a, { label: String(event.label) }]);
          else if (event.type === 'text') {
            gotText = true;
            setStreamText((t) => t + String(event.delta));
          } else if (event.type === 'mock') setMockNotice(String(event.reason));
          else if (event.type === 'error') setError(String(event.message));
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(e instanceof Error ? e.message : String(e));
      // Stopped before any word: the server removed the message — give the text back to edit.
      else if (!gotText && !retry) setInput(text);
    } finally {
      streamingRef.current = false;
      setStreaming(false);
      setStreamText('');
      setStreamActivity([]);
      setSkill(null);
      setCreateMode(null);
      abortRef.current = null;
      runningChatRef.current = null;
      // The server settles the thread after a stop; read it back a moment later.
      if (controller.signal.aborted) await new Promise((r) => setTimeout(r, 1500));
      if (chatId) await loadThread(chatId);
      await loadList();
      void loadStatus();
    }
  }

  /** Stop on the server (the model and its tools), then drop the stream. */
  function stop() {
    const id = runningChatRef.current;
    if (id)
      void fetch('/api/flo/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: id }) }).catch(
        () => {},
      );
    abortRef.current?.abort();
  }

  async function rename(id: string, title: string) {
    setRenaming(null);
    if (!title.trim()) return;
    const res = await fetch(`/api/flo/conversations/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    }).catch(() => null);
    if (!res?.ok) return toast.error('Could not rename the chat.');
    await loadList();
  }

  async function remove(c: Conversation) {
    if (
      !(await confirmDialog({
        title: `Delete "${c.title || 'this chat'}"?`,
        message: 'The chat goes; documents it saved stay in Documents.',
        confirmLabel: 'Delete',
        danger: true,
      }))
    )
      return;
    const res = await fetch(`/api/flo/conversations/${c.id}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) return toast.error('Could not delete the chat.');
    if (activeId === c.id) openChat(null);
    await loadList();
  }

  function setUpBrief() {
    const brand = SKILLS.find((s) => s.id === 'brand' || s.slash === '/brand');
    if (brand) setSkill(brand);
    setCreateMode('document');
    setInput(
      'Build our brand brief. Ask me for anything you need: the product, what makes it work, proof we can show, who buys it, our voice, and claims we must never make.',
    );
    setMenu(null);
  }

  const empty = messages.length === 0 && !streaming;
  const title = conversations.find((c) => c.id === activeId)?.title ?? 'New chat';

  const chatList = (
    <ChatList
      chats={shownChats}
      activeId={activeId}
      search={search}
      onSearch={setSearch}
      renaming={renaming}
      onRenaming={setRenaming}
      onRename={(id, t) => void rename(id, t)}
      onOpen={(id) => {
        openChat(id);
        setChatsOpen(false);
      }}
      onNew={() => {
        openChat(null);
        setChatsOpen(false);
      }}
      onDelete={(c) => void remove(c)}
    />
  );

  return (
    // The phone top bar is 3.5rem; from md up the chat fills the window.
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-[480px] md:h-dvh">
      {/* Chats */}
      <aside className="hidden w-[272px] shrink-0 flex-col border-r border-line bg-surface md:flex">{chatList}</aside>
      <Modal open={chatsOpen} onClose={() => setChatsOpen(false)} title="Chats">
        <div className="-mx-2 flex max-h-[65vh] flex-col">{chatList}</div>
      </Modal>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface/80 px-4 backdrop-blur md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <IconButton label="Chats" size="sm" className="md:hidden" onClick={() => setChatsOpen(true)}>
              <Icon d="M4 6h16M4 12h16M4 18h10" />
            </IconButton>
            <p className="truncate text-subsection text-ink" title={title}>
              {title}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {status?.backend && (
              <Badge
                tone={status.backend === 'mock' ? 'warn' : 'neutral'}
                title={status.backend === 'plan' ? 'Runs on the Claude Pro/Max sign-in (Account)' : undefined}
              >
                {BACKEND_LABEL[status.backend]}
              </Badge>
            )}
            <Button href="/copywriter/documents" size="sm" variant="ghost" className="md:hidden" aria-label="Documents" title="Documents">
              <Icon d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6 md:py-8">
          {status && !status.ready && (
            <Notice tone="warn" className="mx-auto mb-6 max-w-[720px]" title="The AI Copywriter cannot answer yet">
              {status.message}{' '}
              <Link href="/accounts" className="underline">
                Open Account
              </Link>
            </Notice>
          )}
          {status?.ready && !status.context.brief && empty && (
            <Notice
              tone="info"
              className="mx-auto mb-6 max-w-[720px]"
              title="No brand brief yet"
              action={
                <Button size="sm" variant="primary" onClick={setUpBrief}>
                  Set up the brand brief
                </Button>
              }
            >
              Every skill reads it before it writes. Without it, copy is generic and claims are marked as assumptions.
            </Notice>
          )}
          {empty ? (
            <div className="mx-auto mt-6 max-w-[720px] md:mt-14">
              <div className="text-center">
                <span className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-accent-soft text-accent">
                  <Icon
                    d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z M19 15l.8 1.9 1.9.8-1.9.8L19 20.5l-.8-1.9-1.9-.8 1.9-.8z"
                    size={22}
                  />
                </span>
                <h1 className="text-[26px] font-semibold leading-tight tracking-tight text-ink md:text-display">What should we write?</h1>
                <p className="mt-2 text-body text-ink-3">Scripts, hooks, angles and briefs — grounded in your brand.</p>
              </div>
              {/* Starters only fill the box: nothing is sent until you press Send. */}
              <div className="mt-8 grid gap-2.5 sm:grid-cols-2">
                {STARTERS.map((s) => (
                  <button
                    key={s.title}
                    onClick={() => setInput(s.prompt)}
                    className="flex min-w-0 flex-col items-stretch justify-start rounded-card border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-line-strong hover:bg-subtle"
                  >
                    <span className="block truncate text-[14px] font-medium text-ink" title={s.title}>
                      {s.title}
                    </span>
                    <span className="mt-0.5 block line-clamp-2 text-secondary text-ink-3">{s.prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-[720px] space-y-8">
              {messages.map((m, i) => (
                <Message key={m.id} message={m} artifacts={artifactsFor(i)} onOpenDoc={setOpenDoc} />
              ))}
              {unanswered && !error && (
                <Notice
                  tone="warn"
                  action={
                    <Button size="sm" onClick={() => void send({ retryText: textOf(last) })}>
                      Retry
                    </Button>
                  }
                >
                  This message has no reply.
                </Notice>
              )}
              {streaming && (
                <div>
                  <ActivityChips activity={streamActivity} skill={skill} pending={streamActivity.length > 0 && !streamText} />
                  <Markdown text={streamText} />
                  {!streamText && streamActivity.length === 0 && (
                    <p className="flex items-center gap-2 text-body text-ink-3">
                      <Spinner size={14} /> Thinking…
                    </p>
                  )}
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {mockNotice && (
          <div className="px-4 md:px-6">
            <Notice tone="warn" className="mx-auto mb-2 w-full max-w-[720px]" title="Mock mode — this reply is not real output.">
              {mockNotice}
            </Notice>
          </div>
        )}
        {error && (
          <div className="px-4 md:px-6">
            <Notice
              tone="danger"
              className="mx-auto mb-2 w-full max-w-[720px] break-words"
              action={
                unanswered ? (
                  <Button size="sm" onClick={() => void send({ retryText: textOf(last) })}>
                    Retry
                  </Button>
                ) : undefined
              }
            >
              {error}
            </Notice>
          </div>
        )}

        {/* Composer */}
        <div className="px-4 pb-4 md:px-6 md:pb-6">
          <div className="relative mx-auto max-w-[720px] rounded-[20px] border border-line-strong bg-surface shadow-card transition-shadow focus-within:border-accent-line focus-within:ring-4 focus-within:ring-focus">
            <div className="flex min-w-0 flex-wrap items-center gap-1 px-2.5 pt-2">
              <ToolbarButton
                icon="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"
                active={menu === 'create' || !!createMode}
                onClick={() => setMenu(menu === 'create' ? null : 'create')}
              >
                {createMode ? `Create: ${CREATE_MODES.find((c) => c.id === createMode)?.name}` : 'Create'}
              </ToolbarButton>
              <ToolbarButton
                icon="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"
                active={menu === 'skills' || !!skill}
                onClick={() => setMenu(menu === 'skills' ? null : 'skills')}
              >
                {skill ? `Skill: ${skill.name}` : 'Skills'}
              </ToolbarButton>
              <ToolbarButton
                icon="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"
                active={menu === 'context'}
                onClick={() => setMenu(menu === 'context' ? null : 'context')}
              >
                Context
                {status && !status.context.brief && <span className="ml-1 size-1.5 rounded-full bg-warn" aria-label="no brand brief" />}
              </ToolbarButton>
            </div>

            <textarea
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                // Typing "/" first opens the skill list, as the Skills button does.
                if (e.target.value === '/') {
                  setMenu('skills');
                  setSkillQuery('');
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
                if (e.key === 'Escape') setMenu(null);
              }}
              rows={3}
              placeholder={status && !status.ready ? 'Waiting for Claude access (see above)…' : 'Tell the AI Copywriter what you want to write…'}
              className="block max-h-[40vh] min-h-[84px] w-full resize-none bg-transparent px-4 py-2.5 text-body leading-relaxed text-ink outline-none placeholder:text-ink-4"
            />

            <div className="flex min-w-0 items-center gap-2 px-2.5 pb-2.5">
              <Select controlSize="sm" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model" className="w-auto max-w-[200px] truncate">
                {FLO_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
              <span className="hidden min-w-0 truncate text-caption text-ink-3 lg:inline">Enter to send · Shift+Enter for a new line</span>
              {streaming ? (
                <Button size="sm" className="ml-auto shrink-0" onClick={stop}>
                  <Icon d="M7 7h10v10H7z" size={14} /> Stop
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  className="ml-auto shrink-0"
                  onClick={() => void send()}
                  disabled={!input.trim() || (status !== null && !status.ready)}
                  aria-label="Send"
                >
                  Send <Icon d="M5 12h14M13 6l6 6-6 6" size={15} />
                </Button>
              )}
            </div>

            {menu === 'create' && (
              <Popover onClose={() => setMenu(null)}>
                <p className="px-3.5 pb-1 pt-3 text-secondary text-ink-3">Choose what this turn should leave behind.</p>
                {CREATE_MODES.map((c) => (
                  <MenuRow
                    key={c.id}
                    title={c.name}
                    blurb={c.blurb}
                    selected={createMode === c.id}
                    onClick={() => {
                      setCreateMode(createMode === c.id ? null : c.id);
                      setMenu(null);
                    }}
                  />
                ))}
              </Popover>
            )}

            {menu === 'skills' && (
              <Popover onClose={() => setMenu(null)}>
                <input
                  autoFocus
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="Search skills"
                  className="w-full border-b border-line px-3.5 py-3 text-body outline-none placeholder:text-ink-4"
                />
                <div className="max-h-[320px] overflow-y-auto">
                  {filteredSkills.map((s) => (
                    <MenuRow
                      key={s.id}
                      title={s.name}
                      blurb={s.blurb}
                      trailing={s.slash}
                      selected={skill?.id === s.id}
                      onClick={() => {
                        setSkill(s);
                        setInput((v) => (v === '/' ? '' : v));
                        setMenu(null);
                      }}
                    />
                  ))}
                </div>
                <p className="border-t border-line px-3.5 py-2.5 text-caption text-ink-3">Type / at the start of a message to open this list.</p>
              </Popover>
            )}

            {menu === 'context' && (
              <Popover onClose={() => setMenu(null)}>
                <p className="px-3.5 pb-1 pt-3 text-secondary text-ink-3">What the AI Copywriter reads before it writes.</p>
                <ContextRow
                  ok={Boolean(status?.context.brief)}
                  label="Brand brief"
                  detail={status?.context.brief ? 'Saved — every skill reads it' : 'Not saved yet — copy will be generic'}
                />
                <ContextRow
                  ok={(status?.context.documents ?? 0) > 0}
                  label="Saved documents"
                  detail={status ? `${status.context.documents} in Documents` : '…'}
                />
                <ContextRow
                  ok={(status?.context.projects ?? 0) > 0}
                  label="Video projects"
                  detail={status ? `${status.context.projects} shipped scripts to learn the voice from` : '…'}
                />
                {status && !status.context.brief && (
                  <div className="border-t border-line p-3">
                    <Button size="sm" variant="primary" onClick={setUpBrief}>
                      Set up the brand brief
                    </Button>
                  </div>
                )}
              </Popover>
            )}
          </div>
        </div>
      </div>
      <DocViewer key={openDoc ?? 'none'} id={openDoc} onClose={() => setOpenDoc(null)} onChanged={() => activeId && void loadThread(activeId)} />
    </div>
  );
}

// ── pieces ───────────────────────────────────────────────────────────────────

/** Ideas for an empty chat: they only fill the box. */
const STARTERS = [
  {
    title: 'Five scroll-stopping hooks',
    prompt: 'Write 5 scroll-stopping hooks for our best-selling product, each under 12 words, with the angle it plays on.',
  },
  {
    title: 'A 30-second UGC script',
    prompt:
      'Write a 30-second UGC script for our product: a creator talking to camera, a hook in the first 2 seconds, one proof point and a clear call to action.',
  },
  {
    title: 'Angles to test',
    prompt: 'Give me 6 different ad angles for our product — pain, desire, proof, comparison, gift, urgency — with one headline each.',
  },
  {
    title: 'Headlines for an image ad',
    prompt: 'Write 10 short headlines (max 6 words) for a static image ad of our product, plus a one-line subhead for the best three.',
  },
] as const;

/** A 24-unit line icon drawn with the current colour. */
function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="shrink-0"
    >
      <path d={d} />
    </svg>
  );
}

/** The chat list: new chat, search, each chat with its date and a ⋯ menu (rename, delete). */
function ChatList(props: {
  chats: Conversation[];
  activeId: string | null;
  search: string;
  onSearch: (v: string) => void;
  renaming: { id: string; title: string } | null;
  onRenaming: (r: { id: string; title: string } | null) => void;
  onRename: (id: string, title: string) => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (c: Conversation) => void;
}) {
  return (
    <>
      <div className="space-y-2 p-3">
        <Button variant="primary" className="w-full" onClick={props.onNew}>
          <Icon d="M12 5v14M5 12h14" size={16} /> New chat
        </Button>
        <Input controlSize="sm" value={props.search} onChange={(e) => props.onSearch(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Chats">
        {props.chats.length === 0 && <p className="px-2.5 py-3 text-secondary text-ink-3">{props.search ? 'No chat matches.' : 'No chats yet.'}</p>}
        {props.chats.map((c) => {
          const active = props.activeId === c.id;
          return (
            <div key={c.id} className={`group flex min-w-0 items-center gap-1 rounded-control pr-1 ${active ? 'bg-selected' : 'hover:bg-subtle'}`}>
              {props.renaming?.id === c.id ? (
                <input
                  autoFocus
                  value={props.renaming.title}
                  onChange={(e) => props.onRenaming({ id: c.id, title: e.target.value })}
                  onBlur={() => props.onRename(c.id, props.renaming!.title)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') props.onRename(c.id, props.renaming!.title);
                    if (e.key === 'Escape') props.onRenaming(null);
                  }}
                  aria-label="Chat name"
                  className="m-1 h-8 min-w-0 flex-1 rounded-md border border-accent-line bg-surface px-2 text-secondary outline-none focus:ring-4 focus:ring-focus"
                />
              ) : (
                <button onClick={() => props.onOpen(c.id)} className="min-w-0 flex-1 px-2.5 py-2 text-left" title={c.title || 'Untitled chat'}>
                  <span className={`block truncate text-secondary ${active ? 'font-medium text-ink' : 'text-ink-2'}`}>{c.title || 'Untitled chat'}</span>
                  <span className="block text-caption text-ink-3">{when(c.updatedAt)}</span>
                </button>
              )}
              {props.renaming?.id !== c.id && (
                <span
                  className={`shrink-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${active ? 'opacity-100' : 'opacity-0 max-md:opacity-100'}`}
                >
                  <Menu
                    label={`Actions for ${c.title || 'this chat'}`}
                    trigger={(p) => (
                      <button {...p} className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-selected hover:text-ink">
                        <Icon d="M5 12h.01M12 12h.01M19 12h.01" size={18} />
                      </button>
                    )}
                    items={[
                      { label: 'Rename', onSelect: () => props.onRenaming({ id: c.id, title: c.title }) },
                      'divider',
                      { label: 'Delete', danger: true, onSelect: () => props.onDelete(c) },
                    ]}
                  />
                </span>
              )}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-line p-3">
        <Button href="/copywriter/documents" variant="ghost" className="w-full justify-start">
          <Icon d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" size={17} /> Documents
        </Button>
      </div>
    </>
  );
}

function Message({ message, artifacts, onOpenDoc }: { message: StoredMessage; artifacts: Artifact[]; onOpenDoc: (id: string) => void }) {
  const text = textOf(message);
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="min-w-0 max-w-[85%] rounded-[20px] rounded-br-md bg-selected px-4 py-2.5 text-ink md:max-w-[78%]">
          {message.skill && (
            <Badge tone="accent" className="mb-1.5">
              {SKILLS.find((s) => s.id === message.skill)?.name ?? message.skill}
            </Badge>
          )}
          <p className="whitespace-pre-wrap break-words text-body leading-relaxed">{text}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="group flex min-w-0 gap-3">
      <span className="mt-0.5 hidden size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent sm:grid" aria-hidden>
        <Icon d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" size={14} />
      </span>
      <div className="min-w-0 flex-1">
        <ActivityChips activity={message.activity} />
        <Markdown text={text} />
        <ArtifactList artifacts={artifacts} onOpenDoc={onOpenDoc} />
        {text && (
          <div className="mt-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
            <Button size="sm" variant="ghost" className="-ml-2" onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success('Copied.'))}>
              <Icon d="M8 8h11v11H8zM5 16V5h11" size={15} /> Copy
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function ActivityChips(props: { activity: { label: string }[]; skill?: Skill | null; pending?: boolean }) {
  if (props.activity.length === 0 && !props.skill) return null;
  return (
    <div className="mb-2.5 flex min-w-0 flex-wrap gap-1.5">
      {props.skill && <Badge tone="accent">{props.skill.name}</Badge>}
      {props.activity.map((a, i) => (
        <span
          key={i}
          title={a.label}
          className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-full border px-2.5 py-0.5 text-caption ${
            a.label.startsWith('MOCK')
              ? 'border-warn-line bg-warn-soft font-semibold text-warn'
              : props.pending && i === props.activity.length - 1
                ? 'animate-pulse border-accent-line bg-accent-soft text-violet-800'
                : 'border-line bg-subtle text-ink-3'
          }`}
        >
          {/* A finished step drops its "…" ("Reading a document…" → "Reading a document"). */}
          {props.pending && i === props.activity.length - 1 ? a.label : a.label.replace(/…$/, '')}
        </span>
      ))}
    </div>
  );
}

/** What a reply made: documents open in the viewer; images and clips show here. */
function ArtifactList({ artifacts, onOpenDoc }: { artifacts: Artifact[]; onOpenDoc: (id: string) => void }) {
  if (artifacts.length === 0) return null;
  const media = artifacts.filter((a) => (a.kind === 'image' || a.kind === 'video') && a.mediaUrl);
  const docs = artifacts.filter((a) => !media.includes(a));
  return (
    <div className="mt-3 space-y-2">
      {media.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {media.map((a) =>
            a.kind === 'image' ? (
              <button key={a.id} onClick={() => onOpenDoc(a.id)} className="overflow-hidden rounded-control border border-line" title={a.title}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.mediaUrl!} alt={a.title} className="h-40 w-auto max-w-full object-cover" />
              </button>
            ) : (
              <video key={a.id} src={a.mediaUrl!} controls className="h-48 max-w-full rounded-control border border-line" />
            ),
          )}
        </div>
      )}
      {docs.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {docs.map((a) => (
            <button
              key={a.id}
              onClick={() => onOpenDoc(a.id)}
              title={a.title}
              className="inline-flex min-w-0 max-w-full items-center gap-2.5 rounded-control border border-line-strong bg-surface px-3 py-2 text-left transition-colors hover:bg-subtle"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
                <Icon d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5" size={16} />
              </span>
              <span className="min-w-0">
                <span className="block max-w-[300px] truncate text-secondary font-medium text-ink">{a.title}</span>
                <span className="block text-caption text-accent">Open document</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ToolbarButton(props: { icon: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      className={`inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors ${
        props.active ? 'bg-accent-soft font-medium text-violet-800' : 'text-ink-2 hover:bg-subtle hover:text-ink'
      }`}
    >
      <Icon d={props.icon} size={15} />
      <span className="truncate">{props.children}</span>
    </button>
  );
}

function Popover(props: { children: React.ReactNode; onClose: () => void }) {
  // Escape closes it wherever the focus is (after a click it sits on the toolbar button).
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={props.onClose} />
      <div className="absolute bottom-full left-2 right-2 z-20 mb-2 overflow-hidden rounded-card border border-line bg-surface shadow-pop animate-pop-in sm:right-auto sm:w-[420px]">
        {props.children}
      </div>
    </>
  );
}

function MenuRow(props: { title: string; blurb: string; trailing?: string; selected?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={props.onClick}
      title={props.blurb}
      className={`flex w-full min-w-0 items-start gap-3 px-3.5 py-2.5 text-left hover:bg-subtle ${props.selected ? 'bg-accent-soft' : ''}`}
    >
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${props.selected ? 'bg-accent' : 'bg-line-strong'}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium leading-tight text-ink">{props.title}</span>
        <span className="mt-0.5 block truncate text-secondary text-ink-3">{props.blurb}</span>
      </span>
      {props.trailing && <span className="shrink-0 font-mono text-caption text-ink-3">{props.trailing}</span>}
    </button>
  );
}

function ContextRow(props: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-3 px-3.5 py-2.5">
      <span
        className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-caption font-semibold ${props.ok ? 'bg-success-soft text-success' : 'bg-warn-soft text-warn'}`}
      >
        {props.ok ? '✓' : '!'}
      </span>
      <span className="min-w-0">
        <span className="block text-[14px] leading-tight text-ink">{props.label}</span>
        <span className="block text-caption text-ink-3">{props.detail}</span>
      </span>
    </div>
  );
}
