import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction, useLive, useChatRead, useTypingSignal, useSession, stageChatFile, unstageChatFile, fileUrl } from './api';
import { whoLabel } from './Activity';
import { when, plural } from './model';
import { Icon, Presence, TypingRow, initialsOf, FileViewer, fileKind, fileSize } from './ui';
import { EMOJI_GROUPS, recentEmoji, rememberEmoji, emojiName, isJumbo } from './emoji';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react';
import type { Live, Recipients, TypingSignal } from './api';
import type { Emoji } from './emoji';
import type { Toast } from './ui';
import type { Chat, ChatMessage, ClientLink, FileInfo, Snapshot } from '../../shared/api';

/* Messages: plain messaging between the project team and its clients, in a launcher at
 * the bottom right. It is not tied to any item, so one message can cover many. A
 * client has one conversation, with the team. The team has one per client, and can
 * write to several clients at once (each gets a private copy in their own
 * conversation) or to everyone. Messages carry text, emoji and files.
 *
 * Anything can open the window with openChat(key). The team's keys: "<link id>",
 * "<id>,<id>" for several, "all" for everyone, "" to choose recipients first.
 */
const OPEN = 'pm:open-chat';
export const openChat = (key: string) => window.dispatchEvent(new CustomEvent(OPEN, { detail: key }));

const MAX_ATTACH = 10;
const INBOX = 'inbox';

// The team's selection: 'all', or a list of client link ids (possibly empty).
const parseSel = (key: string): Recipients => (key === 'all' ? 'all' : String(key).split(',').filter(Boolean).map(Number).filter(Number.isInteger));
const keyOf = (sel: Recipients) => (sel === 'all' ? 'all' : sel.join(','));

// Names as the team set them when inviting. Two open links with the same name are told
// apart by their link number.
type Names = Map<number, string>;
function clientNames(links: ClientLink[]): Names {
  const count = new Map<string, number>();
  for (const l of links) if (l.status === 'active') count.set(l.label, (count.get(l.label) || 0) + 1);
  return new Map(links.map((l) => [l.id, (count.get(l.label) || 0) > 1 ? `${l.label || 'Client'} · #${l.id}` : l.label || 'Client']));
}

// The team's inbox: one row per client conversation (with messages to everyone in it),
// and one for messages to everyone. Newest first.
// One row of the team's inbox: a client's conversation, or 'all' for messages to everyone.
interface Conversation {
  key: string;
  thread: number | 'all';
  title: string;
  last: ChatMessage | undefined;
  unread: number;
}

function conversations(chat: Chat, names: Names) {
  const out: Conversation[] = [];
  const threads = new Set(chat.messages.filter((m) => m.thread).map((m) => m.thread as number));
  for (const id of threads) {
    const cutoff = chat.clearThrough?.[id] || 0;
    const t = chat.messages.filter((m) => (m.thread === id || m.thread === null) && m.id > cutoff);
    if (!t.length) continue;
    out.push({ key: String(id), thread: id, title: names.get(id) || t.find((m) => m.thread === id)?.threadLabel || 'Client', last: t.at(-1), unread: chat.threadUnread?.[id] || 0 });
  }
  const all = chat.messages.filter((m) => m.thread === null && m.id > (chat.clearThrough?.all || 0));
  if (all.length) out.push({ key: 'all', thread: 'all', title: 'Everyone', last: all.at(-1), unread: 0 });
  return out.sort((a, b) => (b.last?.at || '').localeCompare(a.last?.at || ''));
}

function preview(m: ChatMessage | undefined) {
  if (!m) return 'No messages yet';
  const files = m.files?.length ? plural(m.files.length, 'file') : '';
  return (m.author === 'team' ? 'You: ' : '') + (m.text || (files ? `Sent ${files}` : ''));
}

// How much of the page footer is on screen, so the launcher can sit above it rather
// than on top of it. Scroll is caught in the capture phase, so a scrolling inner
// pane (the phone layout) counts as well as the window.
function useFooterClearance() {
  const [px, setPx] = useState(0);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const f = document.querySelector('footer.footer');
      const top = f ? f.getBoundingClientRect().top : Infinity;
      const next = Math.max(0, Math.round(window.innerHeight - top));
      setPx((cur) => (cur === next ? cur : next));
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    document.addEventListener('scroll', soon, { capture: true, passive: true });
    window.addEventListener('resize', soon);
    const settle = setInterval(measure, 1000); // content above the footer can grow without a scroll
    return () => {
      document.removeEventListener('scroll', soon, { capture: true });
      window.removeEventListener('resize', soon);
      clearInterval(settle);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return px;
}

interface ChatDockProps {
  data: Snapshot;
  perspective: 'admin' | 'client';
  toast: Toast;
  // Raise the launcher above a bottom bar.
  lift?: boolean;
}

export function ChatDock({ data, perspective, toast, lift = false }: ChatDockProps) {
  const footer = useFooterClearance();
  const team = perspective === 'admin';
  const chat: Chat = data.chat || { messages: [], unread: 0 };
  const [open, setOpen] = useState(false);
  // The team moves between its inbox and conversations; a client has one conversation.
  const [view, setView] = useState(INBOX);
  const launcher = useRef<HTMLButtonElement>(null);
  // Only clients who can still sign in can be written to; names are the invite names.
  const active = useMemo(() => (data.links || []).filter((l) => l.status === 'active'), [data.links]);
  const names = useMemo(() => clientNames(data.links || []), [data.links]);
  const list = useMemo(() => (team ? conversations(chat, names) : []), [team, chat, names]);

  useEffect(() => {
    const go = (e: Event) => { setView((e as CustomEvent<string>).detail ?? INBOX); setOpen(true); };
    window.addEventListener(OPEN, go);
    return () => window.removeEventListener(OPEN, go);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    // A file preview on top handles its own Escape.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      setOpen(false);
      requestAnimationFrame(() => launcher.current?.focus());
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);

  const close = () => { setOpen(false); requestAnimationFrame(() => launcher.current?.focus()); };
  const inConversation = !team || view !== INBOX;

  return (
    <>
      {!open && (
        <button ref={launcher} type="button" className={`ch-launch${lift ? ' is-lifted' : ''}`} style={footer ? { '--ch-foot': `${footer}px` } : undefined} onClick={() => { setView(INBOX); setOpen(true); }}
          aria-label={chat.unread ? `Messages, ${chat.unread} unread` : 'Messages'} aria-haspopup="dialog">
          {Icon.chat(24)}
          {chat.unread > 0 && <span className="ch-launch-n" data-digits={Math.min(String(chat.unread).length, 3)} aria-hidden="true">{chat.unread > 99 ? '99+' : chat.unread}</span>}
        </button>
      )}
      {open && (
        <section className={`ch-panel${inConversation ? '' : ' is-list'}`} role="dialog" aria-modal="false" aria-label="Messages">
          {inConversation ? (
            <ConversationView chat={chat} sel={team ? parseSel(view) : null} team={team} links={data.links || []} active={active} names={names} toast={toast}
              onBack={team ? () => setView(INBOX) : null} onClose={close} onSelect={(sel) => setView(keyOf(sel))} />
          ) : (
            <Inbox list={list} chat={chat} onOpen={setView} onNew={() => setView('')} onClose={close} toast={toast} />
          )}
        </section>
      )}
    </>
  );
}

interface HeadProps {
  title: string;
  sub?: string;
  onBack?: (() => void) | null;
  onClose: () => void;
  onNew?: () => void;
  children?: ReactNode;
}

function Head({ title, sub, onBack, onClose, onNew, children }: HeadProps) {
  return (
    <header className="ch-head">
      {onBack && <button type="button" className="ch-icon" onClick={onBack} aria-label="Back to messages">{Icon.chevronLeft(20)}</button>}
      <div className="ch-head-text">
        <h2 className="ch-title">{title}</h2>
        {sub && <p className="ch-sub">{sub}</p>}
        {children}
      </div>
      {onNew && (
        <button type="button" className="ch-icon ch-compose-btn" onClick={onNew} aria-label="New message" title="New message">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" /></svg>
        </button>
      )}
      <button type="button" className="ch-icon" onClick={onClose} aria-label="Close messages">{Icon.close(18)}</button>
    </header>
  );
}

// The team's inbox.
interface InboxProps {
  list: Conversation[];
  chat: Chat;
  onOpen: (key: string) => void;
  onNew: () => void;
  onClose: () => void;
  toast: Toast;
}

function Inbox({ list, chat, onOpen, onNew, onClose, toast }: InboxProps) {
  const [q, setQ] = useState('');
  const [undoItems, setUndoItems] = useState<Conversation[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const clear = useAction({ onError: (e) => toast(e.message) });
  const restore = useAction({ onError: (e) => toast(e.message) });
  const restoreReset = useAction({ onError: (e) => toast(e.message) });
  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
  }, []);
  const removeUndo = (key: string) => {
    clearTimeout(timers.current.get(key));
    timers.current.delete(key);
    setUndoItems((items) => items.filter((item) => item.key !== key));
  };
  const clearThread = (conversation: Conversation) => {
    clear.mutate({ path: '/chat/clear', body: { thread: conversation.key } }, {
      onSuccess: () => {
        setUndoItems((items) => [...items.filter((item) => item.key !== conversation.key), conversation]);
        clearTimeout(timers.current.get(conversation.key));
        timers.current.set(conversation.key, setTimeout(() => removeUndo(conversation.key), 10000));
      }
    });
  };
  const undoThread = (conversation: Conversation) => {
    restore.mutate({ path: `/chat/clear/${encodeURIComponent(conversation.key)}`, method: 'DELETE' }, {
      onSuccess: () => removeUndo(conversation.key)
    });
  };
  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((c) => `${c.title} ${c.last?.text || ''}`.toLowerCase().includes(needle)) : list;
  const now = Date.now();
  return (
    <>
      <Head title="Messages" sub="Your conversations with clients" onClose={onClose} onNew={onNew} />
      {undoItems.length > 0 && (
        <div className="ch-undo-list" aria-live="polite">
          {undoItems.map((item) => (
            <div className="ch-undo" key={item.key}>
              <span>{item.title} removed from inbox</span>
              <button type="button" className="btn-link" onClick={() => undoThread(item)} disabled={restore.isPending}>Undo</button>
            </div>
          ))}
        </div>
      )}
      {chat.resetAvailable && (
        <div className="ch-undo-list" aria-live="polite">
          <div className="ch-undo">
            <span>Previous inbox conversations are hidden; client histories are unchanged.</span>
            <button type="button" className="btn-link" onClick={() => restoreReset.mutate({ path: '/chat/reset', method: 'DELETE' })}
              disabled={restoreReset.isPending}>Restore</button>
          </div>
        </div>
      )}
      {list.length > 5 && (
        <div className="ch-tools">
          <label className="ch-search">
            <span className="sr-only">Find a conversation</span>
            {Icon.search(15)}
            <input type="search" className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a client or a message" />
          </label>
        </div>
      )}
      <div className="ch-body">
        {list.length === 0 ? (
          <div className="ch-empty">
            <p className="ch-empty-title">No conversations yet</p>
            <p>Message one client, several, or everyone. Their replies arrive here.</p>
            <button type="button" className="btn-link ch-empty-link" onClick={onNew}>Write a message</button>
          </div>
        ) : shown.length === 0 ? (
          <div className="ch-empty"><p>Nothing matches “{q.trim()}”.</p></div>
        ) : (
          <ul className="ch-list">
            {shown.map((c) => (
              <li key={c.key}>
                <div className="ch-row-wrap">
                  <button type="button" className={`ch-row${c.unread ? ' is-unread' : ''}`} onClick={() => onOpen(c.key)}>
                    <span className={`avatar ${c.thread === 'all' ? 'av-team' : 'av-client'}`} aria-hidden="true">{c.thread === 'all' ? 'All' : initialsOf(c.title)}</span>
                    <span className="ch-row-text">
                      <span className="ch-row-top">
                        <span className="ch-row-title">{c.title}</span>
                        {c.last && <span className="ch-row-time">{when(c.last.at, now)}</span>}
                      </span>
                      <span className="ch-row-last">{preview(c.last)}</span>
                    </span>
                    {c.unread > 0 && <span className="unread" data-digits={Math.min(String(c.unread).length, 3)} aria-label={`${c.unread} unread`}>{c.unread > 99 ? '99+' : c.unread}</span>}
                  </button>
                  <button type="button" className="ch-delete" onClick={() => clearThread(c)} disabled={clear.isPending}
                    aria-label={`Delete ${c.title} conversation`} title="Delete conversation">{Icon.trash(16)}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

// ---- recipients (team only) ----

// "To" for the team: chips for who is chosen, and a list of every client with an open
// link, by the name they were invited under. Everyone is one choice; any number of
// clients is the other.
interface RecipientsProps {
  messages: ChatMessage[];
  sel: Recipients;
  // Clients with an open link.
  active: ClientLink[];
  names: Names;
  live: Live;
  onSelect: (sel: Recipients) => void;
  startOpen: boolean;
}

function RecipientPicker({ messages, sel, active, names, live, onSelect, startOpen }: RecipientsProps) {
  const [open, setOpen] = useState(startOpen);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const ids = sel === 'all' ? [] : sel;

  // Clients the team talked with most recently first; then everyone else by name.
  const lastOn = useMemo(() => {
    const m = new Map<number, string>();
    for (const x of messages) if (x.thread) m.set(x.thread, x.at);
    return m;
  }, [messages]);
  const clients = useMemo(() => [...active].sort((a, b) => {
    const la = lastOn.get(a.id) || '';
    const lb = lastOn.get(b.id) || '';
    if (la || lb) return lb.localeCompare(la);
    return (names.get(a.id) ?? '').localeCompare(names.get(b.id) ?? '');
  }), [active, lastOn, names]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? clients.filter((l) => (names.get(l.id) ?? '').toLowerCase().includes(needle)) : clients;

  useEffect(() => {
    if (!open) return undefined;
    requestAnimationFrame(() => box.current?.querySelector('input')?.focus());
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !toggle.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const flip = (id: number) => onSelect(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const chosen = sel === 'all' ? ['Everyone'] : ids.map((id) => names.get(id) || 'Client');
  const now = Date.now();

  return (
    <div className="ch-rcpt">
      <button ref={toggle} type="button" className={`ch-rcpt-field${chosen.length ? '' : ' is-empty'}`} aria-expanded={open} aria-controls="ch-rcpt-pop"
        onClick={() => setOpen((v) => !v)}>
        <span className="ch-rcpt-label">To</span>
        <span className="ch-rcpt-chips">
          {chosen.length === 0 && <span className="ch-rcpt-none">Choose who it is for</span>}
          {chosen.slice(0, 2).map((n) => <span key={n} className="ch-rcpt-chip">{n}</span>)}
          {chosen.length > 2 && <span className="ch-rcpt-more">+{chosen.length - 2} more</span>}
        </span>
        {Icon.chevronDown(16)}
      </button>
      {open && (
        <div ref={box} id="ch-rcpt-pop" className="ch-rcpt-pop" role="group" aria-label="Recipients"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); toggle.current?.focus(); } }}>
          {clients.length > 6 && (
            <label className="ch-search ch-rcpt-search">
              <span className="sr-only">Find a client</span>
              {Icon.search(15)}
              <input type="search" className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a client by name" />
            </label>
          )}
          <ul className="ch-rcpt-list">
            {!needle && (
              <li>
                <label className={`ch-rcpt-opt is-all${sel === 'all' ? ' is-on' : ''}`}>
                  <input type="checkbox" checked={sel === 'all'} onChange={() => onSelect(sel === 'all' ? [] : 'all')} />
                  <span className="avatar av-team" aria-hidden="true">All</span>
                  <span className="ch-rcpt-text">
                    <span className="ch-rcpt-name">Everyone</span>
                    <span className="ch-rcpt-meta">One message every client sees, now and later</span>
                  </span>
                </label>
              </li>
            )}
            {shown.map((l) => {
              const on = ids.includes(l.id);
              const state = live.presence.clients[l.id];
              const last = lastOn.get(l.id);
              return (
                <li key={l.id}>
                  <label className={`ch-rcpt-opt${on ? ' is-on' : ''}`}>
                    <input type="checkbox" checked={on} onChange={() => flip(l.id)} />
                    <span className="avatar av-client" aria-hidden="true">{initialsOf(l.label)}</span>
                    <span className="ch-rcpt-text">
                      <span className="ch-rcpt-name">{names.get(l.id)}</span>
                      <span className="ch-rcpt-meta">
                        {state ? <Presence state={state} /> : last ? `Last message ${when(last, now).toLowerCase()}` : 'No messages yet'}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
            {shown.length === 0 && <li className="ch-empty"><p>{clients.length ? `No client matches “${q.trim()}”.` : 'No client has an open link. Invite one from Client access.'}</p></li>}
          </ul>
          <div className="ch-rcpt-foot">
            <span className="small muted">{sel === 'all' ? 'Everyone' : ids.length > 1 ? `${plural(ids.length, 'client')} · each gets a private copy` : ids.length ? '1 client' : 'Nobody chosen yet'}</span>
            <button type="button" className="btn btn-p" onClick={() => { setOpen(false); requestAnimationFrame(() => { const input = document.getElementById('ch-input') as HTMLTextAreaElement | null; (input?.disabled ? toggle.current : input)?.focus(); }); }}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- conversation ----

interface ConversationProps {
  chat: Chat;
  // The team's recipients; null for a client.
  sel: Recipients | null;
  team: boolean;
  links: ClientLink[];
  active: ClientLink[];
  names: Names;
  toast: Toast;
  onBack: (() => void) | null;
  onClose: () => void;
  onSelect: (sel: Recipients) => void;
}

function ConversationView({ chat, sel, team, links, active, names, toast, onBack, onClose, onSelect }: ConversationProps) {
  // The team sees which member sent each team message; clients only ever see SAS Logistics.
  const me = useSession().data?.email || null;
  const act = useAction({ onError: (e) => toast(e.message) });
  const live = useLive();
  const body = useRef<HTMLDivElement>(null);
  const [viewing, setViewing] = useState<{ file: FileInfo; files: FileInfo[] } | null>(null);
  const ids: number[] = team && sel && sel !== 'all' ? sel : [];
  const selKey = team && sel ? keyOf(sel) : '';
  const single = ids.length === 1 ? ids[0] : null;
  const canSend = !team || sel === 'all' || ids.length > 0;
  // The typing signal and the message go to the same people.
  const to = useMemo((): Recipients | undefined => (team ? (sel === 'all' ? 'all' : ids) : undefined), [selKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const typingSignal = useTypingSignal(to);
  useChatRead(chat, { thread: team ? ids : undefined, when: !team || ids.length > 0 });

  // Who got each team message: one batch is one send, whatever number of copies.
  const reachOf = useMemo(() => {
    const m = new Map<string, (number | null | undefined)[]>();
    for (const x of chat.messages) if (x.batch && x.author === 'team') m.set(x.batch, [...(m.get(x.batch) || []), x.thread]);
    return m;
  }, [chat.messages]);
  const msgs = useMemo(() => {
    if (!team) return chat.messages;
    if (sel === 'all') return chat.messages.filter((m) => m.thread === null && m.id > (chat.clearThrough?.all || 0));
    if (!ids.length) return [];
    const seen = new Set<string | undefined>();
    return chat.messages.filter((m) => {
      if (m.thread === null) {
        if (!ids.some((id) => m.id > (chat.clearThrough?.[id] || 0))) return false;
      } else if (m.thread === undefined || !ids.includes(m.thread) || m.id <= (chat.clearThrough?.[m.thread] || 0)) return false;
      if (m.author === 'team') {
        if (seen.has(m.batch)) return false;
        seen.add(m.batch);
      }
      return true;
    });
  }, [chat.messages, chat.clearThrough, team, selKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const partner = single ? links.find((l) => l.id === single) : null;
  const typing = team
    ? Object.keys(live.typing).map(Number).filter((from) => from && ids.includes(from))
      .map((from) => ({ key: from, who: names.get(from) || 'Client', initials: initialsOf(names.get(from)), av: 'av-client' }))
    : live.typing.team ? [{ key: 'team', who: 'SAS Logistics', initials: 'SAS', av: 'av-team' }] : [];

  // Stay at the newest message while the reader is there, including when a picture
  // finishes loading and pushes the conversation taller.
  const pinned = useRef(true);
  const toEnd = () => { if (pinned.current) body.current?.scrollTo({ top: body.current.scrollHeight }); };
  useEffect(toEnd, [msgs.length, typing.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = !team ? 'SAS Logistics'
    : sel === 'all' ? 'Everyone'
    : ids.length === 0 ? 'New message'
    : ids.length === 1 ? names.get(single!) || 'Client'
    : ids.length === 2 ? `${names.get(ids[0])} and ${names.get(ids[1])}`
    : `${names.get(ids[0])} and ${ids.length - 1} others`;
  const reachText = (m: ChatMessage) => {
    if (m.author !== 'team') return null;
    if (!team) return m.broadcast ? 'to all clients' : null;
    if (m.thread === null) return sel === 'all' ? null : 'to everyone';
    const r = reachOf.get(m.batch ?? '') || [m.thread];
    const name = (id: number | null | undefined) => (id == null ? undefined : names.get(id));
    if (r.length === 1) return ids.length > 1 ? `to ${name(r[0]) || 'Client'}` : null;
    return r.length === 2 ? `to ${name(r[0])} and ${name(r[1])}` : `to ${plural(r.length, 'client')}`;
  };
  const now = Date.now();

  return (
    <>
      <Head title={title} onBack={onBack} onClose={onClose}>
        <div className="ch-head-meta">
          {team
            ? (single ? <Presence state={live.presence.clients[single]} lastSeen={partner?.lastUsedAt} />
              : <span className="presence"><span className="presence-state">
                {sel === 'all' ? 'Every client sees what you send' : ids.length ? 'Each gets a private copy; replies come back one by one' : 'Pick recipients below'}
              </span></span>)
            : <Presence state={live.presence.team} lastSeen={live.presence.teamSeen} />}
        </div>
      </Head>
      {team && sel && <RecipientPicker messages={chat.messages} sel={sel} active={active} names={names} live={live} onSelect={onSelect} startOpen={sel !== 'all' && ids.length === 0} />}
      <div className="ch-body ch-thread" ref={body}
        onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
        {msgs.length === 0 && typing.length === 0 && (
          <div className="ch-empty">
            <p className="ch-empty-title">{canSend ? 'Start the conversation' : 'Choose who it is for'}</p>
            <p>{!team ? 'Ask SAS Logistics anything, about one shipment or many. Only you and SAS see this conversation.'
              : sel === 'all' ? 'Every client sees what you send here.'
              : single ? `Only ${names.get(single)} and the team see this conversation.`
              : ids.length ? 'Each client gets the message in their own private conversation.'
              : 'Pick one client, several, or everyone.'}</p>
          </div>
        )}
        <ol className="ch-msgs">
          {msgs.map((m, i) => {
            const mine = team === (m.author === 'team');
            const who = m.author === 'team' ? (team ? 'You' : 'SAS Logistics') : (team ? (m.thread != null && names.get(m.thread)) || m.threadLabel || 'Client' : 'You');
            const prev = msgs[i - 1];
            const first = !prev || prev.author !== m.author || (m.author === 'client' && prev.thread !== m.thread);
            const reach = reachText(m);
            const jumbo = isJumbo(m.text);
            return (
              <li key={m.id} className={`ch-msg${mine ? ' is-mine' : ''}${first ? ' is-first' : ''}`}>
                {!mine && <span className={`avatar ${m.author === 'team' ? 'av-team' : 'av-client'}${first ? '' : ' is-ghost'}`} aria-hidden="true">{m.author === 'team' ? 'SAS' : initialsOf(who)}</span>}
                <div className="ch-msg-col">
                  {first && !mine && <span className="ch-who">{who}</span>}
                  {m.files?.length > 0 && <Attachments files={m.files} onView={setViewing} onLoad={toEnd} />}
                  {m.text && (
                    <div className={`ch-bubble${jumbo ? ' is-jumbo' : ''}`}>
                      <p>{m.text}</p>
                    </div>
                  )}
                  <span className="ch-time">{team && m.sentBy ? `${whoLabel(m.sentBy, me)} · ` : ''}{when(m.at, now)}{reach ? ` · ${reach}` : ''}</span>
                </div>
              </li>
            );
          })}
          {typing.map(({ key, ...t }) => <TypingRow key={key} {...t} />)}
        </ol>
      </div>
      <Composer disabled={!canSend} busy={act.isPending} toast={toast} typingSignal={typingSignal}
        label={!team ? 'Message SAS Logistics' : sel === 'all' ? 'Message everyone' : single ? `Message ${names.get(single)}` : ids.length ? `Message ${plural(ids.length, 'client')}` : 'Choose who it is for first'}
        hint={!team ? 'Message the team' : sel === 'all' ? 'Message everyone' : single ? 'Write a message' : ids.length ? `Message ${plural(ids.length, 'client')}` : 'Choose who first'}
        onSend={(text: string, files: number[], done: () => void) => act.mutate({ path: '/chat/messages', body: { text, files, ...(team ? { to } : {}) } }, { onSuccess: done })} />
      {viewing && <FileViewer file={viewing.file} files={viewing.files} onClose={() => setViewing(null)} />}
    </>
  );
}

// Files on a message: pictures as thumbnails, everything else as a named card.
// What the browser can show opens in the viewer; the rest downloads.
interface AttachmentsProps {
  files: FileInfo[];
  onView: (v: { file: FileInfo; files: FileInfo[] }) => void;
  onLoad: () => void;
}

function Attachments({ files, onView, onLoad }: AttachmentsProps) {
  const viewable = files.filter((f) => f.viewable);
  const pics = files.filter((f) => f.viewable && fileKind(f) === 'IMG');
  const rest = files.filter((f) => !pics.includes(f));
  return (
    <div className="ch-files">
      {pics.length > 0 && (
        <div className={`ch-pics${pics.length > 1 ? ' is-grid' : ''}`}>
          {pics.map((f) => (
            <button key={f.id} type="button" className="ch-pic" onClick={() => onView({ file: f, files: viewable })} aria-label={`Open ${f.name}`}>
              <img src={fileUrl(f)} alt="" onLoad={onLoad} />
            </button>
          ))}
        </div>
      )}
      {rest.map((f) => {
        const inner = (
          <>
            <span className={`file-kind file-kind-${fileKind(f).toLowerCase()}`} aria-hidden="true">{fileKind(f)}</span>
            <span className="ch-file-text"><span className="ch-file-name">{f.name}</span><span className="ch-file-meta">{fileSize(f.size)}{f.viewable ? '' : ' · download'}</span></span>
          </>
        );
        return f.viewable
          ? <button key={f.id} type="button" className="ch-file" onClick={() => onView({ file: f, files: viewable })}>{inner}</button>
          : <a key={f.id} className="ch-file" href={fileUrl(f, true)} download={f.name}>{inner}</a>;
      })}
    </div>
  );
}

// ---- composer ----

// A file attached to the message being written: uploading, uploaded (id), or failed (error).
interface Staged {
  key: string;
  name: string;
  size: number;
  type: string;
  progress: number;
  file: File;
  id?: number;
  error?: string | null;
}

interface ComposerProps {
  disabled: boolean;
  busy: boolean;
  label: string;
  hint: string;
  toast: Toast;
  typingSignal: TypingSignal;
  // Sends the text and uploaded file ids; done() clears the box once it has gone.
  onSend: (text: string, files: number[], done: () => void) => void;
}

function Composer({ disabled, busy, label, hint, toast, typingSignal, onSend }: ComposerProps) {
  const [draft, setDraft] = useState('');
  const [staged, setStaged] = useState<Staged[]>([]);
  const [emoji, setEmoji] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  // Where the cursor was, so an emoji goes in at that point.
  const caret = useRef<[number, number] | null>(null);
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  useEffect(() => { if (!disabled) input.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Files uploaded but never sent go back when the conversation closes.
  useEffect(() => () => { for (const s of stagedRef.current) if (s.id) unstageChatFile(s.id); }, []);

  const patch = (key: string, p: Partial<Staged>) => setStaged((list) => list.map((s) => (s.key === key ? { ...s, ...p } : s)));
  const upload = (key: string, file: File) => {
    patch(key, { progress: 0, error: null });
    stageChatFile(file, (progress) => patch(key, { progress }))
      .then((f) => patch(key, { id: f.id, progress: 1 }))
      .catch((e: Error) => patch(key, { error: e.message || 'Upload failed' }));
  };
  const add = (files: FileList) => {
    const list = [...files];
    if (!list.length) return;
    const room = MAX_ATTACH - stagedRef.current.length;
    if (list.length > room) toast(`A message can carry ${MAX_ATTACH} files.`);
    const take = list.slice(0, Math.max(0, room)).map((file): Staged => ({ key: `${Date.now()}-${Math.random()}`, name: file.name, size: file.size, type: file.type, progress: 0, file }));
    setStaged((cur) => [...cur, ...take]);
    for (const s of take) upload(s.key, s.file);
  };
  const remove = (s: Staged) => {
    if (s.id) unstageChatFile(s.id);
    setStaged((list) => list.filter((x) => x.key !== s.key));
    input.current?.focus();
  };

  const uploading = staged.some((s) => !s.id && !s.error);
  const failed = staged.some((s) => s.error);
  const ready = staged.filter((s) => s.id);
  const empty = !draft.trim() && !ready.length;
  const blocked = disabled || busy || uploading || failed || empty;

  const send = () => {
    if (blocked) return;
    typingSignal.stop();
    onSend(draft.trim(), ready.map((s) => s.id!), () => {
      setDraft('');
      setStaged([]);
      if (input.current) input.current.style.height = 'auto';
    });
  };
  const grow = (el: HTMLTextAreaElement) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 132)}px`; };
  const insert = (e: string) => {
    const el = input.current;
    const at = caret.current ?? [draft.length, draft.length];
    const next = draft.slice(0, at[0]) + e + draft.slice(at[1]);
    setDraft(next);
    rememberEmoji(e);
    const next2: [number, number] = [at[0] + e.length, at[0] + e.length];
    caret.current = next2;
    requestAnimationFrame(() => { if (el) { el.setSelectionRange(next2[0], next2[1]); grow(el); } });
  };
  const note = failed ? 'Retry or remove the file that did not upload.' : uploading ? 'Uploading…' : null;

  return (
    <div className={`ch-compose-wrap${drag ? ' is-drag' : ''}`}
      onDragOver={(e) => { if (!disabled && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
      onDrop={(e) => { if (disabled) return; e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
      {drag && <div className="ch-drop" aria-hidden="true">Drop to attach</div>}
      {emoji && (
        <EmojiPicker anchor={picker} onPick={insert} onClose={(back: boolean) => { setEmoji(false); if (back) requestAnimationFrame(() => picker.current?.focus()); }} />
      )}
      {note && <p className="ch-compose-note" role="status">{note}</p>}
      {/* One card: attachments on top, the field, then a bar with the tools and Send. */}
      <form className={`ch-card${disabled ? ' is-disabled' : ''}`} onSubmit={(e) => { e.preventDefault(); send(); }} aria-busy={busy}>
        {staged.length > 0 && (
          <ul className="ch-staged" aria-label="Attachments">
            {staged.map((s) => (
              <li key={s.key} className={`ch-stage${s.error ? ' is-error' : s.id ? ' is-done' : ' is-up'}`}>
                <span className={`file-kind file-kind-${fileKind(s).toLowerCase()}`} aria-hidden="true">{fileKind(s)}</span>
                <span className="ch-stage-text">
                  <span className="ch-stage-name">{s.name}</span>
                  <span className="ch-stage-meta" role={s.error ? 'alert' : undefined}>{s.error || (s.id ? fileSize(s.size) : `${Math.round((s.progress || 0) * 100)}%`)}</span>
                  {!s.id && !s.error && <span className="ch-stage-bar" style={{ '--p': s.progress || 0 }} aria-hidden="true" />}
                </span>
                {s.error && <button type="button" className="ch-stage-btn" onClick={() => upload(s.key, s.file)}>Retry</button>}
                <button type="button" className="ch-icon ch-stage-x" onClick={() => remove(s)} aria-label={`Remove ${s.name}`}>{Icon.close(14)}</button>
              </li>
            ))}
          </ul>
        )}
        <label htmlFor="ch-input" className="sr-only">{label}</label>
        <textarea id="ch-input" ref={input} className="ch-input" rows={1} value={draft} maxLength={4000} disabled={disabled}
          placeholder={hint || label}
          onChange={(e) => { setDraft(e.target.value); if (!disabled) typingSignal.ping(e.target.value); grow(e.target); }}
          onSelect={(e) => { caret.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); add(e.clipboardData.files); } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        <div className="ch-card-bar">
          <label className={`ch-tool${disabled ? ' is-disabled' : ''}`}>
            <span className="sr-only">Attach files</span>
            <input type="file" multiple disabled={disabled} onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ''; }} />
            {Icon.attach(17)}
          </label>
          <button ref={picker} type="button" className={`ch-tool${emoji ? ' is-on' : ''}`} disabled={disabled} aria-expanded={emoji} aria-haspopup="dialog" aria-label="Add an emoji"
            onClick={() => { const el = input.current; caret.current = el ? [el.selectionStart, el.selectionEnd] : null; setEmoji((v) => !v); }}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" /><path d="M9 9.5h.01" /><path d="M15 9.5h.01" /></svg>
          </button>
          <span className="ch-card-hint" aria-hidden="true">{disabled ? '' : 'Enter to send'}</span>
          <button type="submit" className="ch-send" disabled={blocked} aria-busy={busy} aria-label="Send message">{Icon.send(16)}</button>
        </div>
      </form>
    </div>
  );
}

// ---- emoji ----

interface EmojiPickerProps {
  // The button that opened it; a click on it is not "outside".
  anchor: RefObject<HTMLButtonElement>;
  onPick: (emoji: string) => void;
  // back: return focus to the anchor.
  onClose: (back: boolean) => void;
}

function EmojiPicker({ anchor, onPick, onClose }: EmojiPickerProps) {
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  // Read once per opening, so the grid does not shift under the pointer while picking.
  const [recent] = useState(recentEmoji);
  const needle = q.trim().toLowerCase();
  const groups: [string, Emoji[]][] = needle
    ? [['Results', EMOJI_GROUPS.flatMap(([, l]) => l).filter(([, n]) => n.includes(needle))]]
    : [...(recent.length ? [['Recent', recent.map((e): Emoji => [e, emojiName(e)])] as [string, Emoji[]]] : []), ...EMOJI_GROUPS];

  useEffect(() => {
    box.current?.querySelector('input')?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Arrow keys walk the grid; Escape closes the picker, not the chat.
  const keys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(true); return; }
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.ch-emo')];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' && i < 0 && (e.target as Element).tagName === 'INPUT') { e.preventDefault(); all[0]?.focus(); return; }
    if (i < 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    // Up and down go to the nearest emoji in the row above or below, across group
    // headings, since groups end on short rows.
    const r = all[i].getBoundingClientRect();
    const down = e.key === 'ArrowDown';
    const rows = all.map((b): [HTMLButtonElement, DOMRect] => [b, b.getBoundingClientRect()]).filter(([, b]) => (down ? b.top > r.top + 4 : b.top < r.top - 4));
    if (!rows.length) { if (!down) e.currentTarget.querySelector('input')?.focus(); return; }
    const top = down ? Math.min(...rows.map(([, b]) => b.top)) : Math.max(...rows.map(([, b]) => b.top));
    const row = rows.filter(([, b]) => Math.abs(b.top - top) < 4);
    row.sort((a, b) => Math.abs(a[1].left - r.left) - Math.abs(b[1].left - r.left));
    row[0][0].focus();
    row[0][0].scrollIntoView({ block: 'nearest' });
  };

  return (
    <div ref={box} className="ch-emoji" role="dialog" aria-label="Emoji" onKeyDown={keys}>
      <label className="ch-search ch-emoji-search">
        <span className="sr-only">Find an emoji</span>
        {Icon.search(15)}
        <input type="search" className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an emoji: done, truck, clap" />
      </label>
      <div className="ch-emoji-body">
        {groups.map(([name, list]) => (
          <section key={name} className="ch-emoji-group" aria-label={name}>
            <h3 className="ch-emoji-head">{name}</h3>
            <div className="ch-emoji-grid">
              {list.map(([e, n]) => (
                <button key={e} type="button" className="ch-emo" title={n} aria-label={n} onClick={() => onPick(e)}>{e}</button>
              ))}
            </div>
          </section>
        ))}
        {groups[0]?.[1].length === 0 && <p className="ch-empty">No emoji matches “{q.trim()}”.</p>}
      </div>
    </div>
  );
}
