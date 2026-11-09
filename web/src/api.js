import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

// The session lives in an httpOnly cookie; every write is JSON (the server refuses anything else).
async function call(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? undefined : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || 'server_error', data.message || 'Something went wrong');
  return data;
}

// Errors that mean "this browser is no longer signed in".
export const SIGNED_OUT = new Set(['unauthenticated', 'link_expired', 'link_revoked']);
export const isSignedOut = (err) => err?.status === 401 && SIGNED_OUT.has(err.code);

export const sessionKey = ['session'];
const reviewKey = ['review'];

// { role: 'client' | 'admin', link } when signed in; { role: null, ended } otherwise.
export function useSession() {
  return useQuery({ queryKey: sessionKey, queryFn: () => call('/auth/session'), staleTime: Infinity, retry: 1 });
}

// Emails a client their link and code (the server sends it through Mailtrap).
export const emailLink = (id, to) => call(`/p/links/${id}/email`, { method: 'POST', body: { to } });
// Team sign-in: the server emails a code to an address on the team list, then the code opens it.
export const emailSignInStart = (email) => call('/auth/email/start', { method: 'POST', body: { email } });
export const emailSignInVerify = (email, code) => call('/auth/email/verify', { method: 'POST', body: { email, code } });
export const login = (code, token) => call('/auth/login', { method: 'POST', body: { code, token } });

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => call('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      qc.removeQueries({ queryKey: reviewKey });
      qc.setQueryData(sessionKey, { role: null, ended: 'logout' });
    }
  });
}

// Drops the cached session when the server says it is gone, so the gate shows.
function signOutLocally(qc, err) {
  qc.removeQueries({ queryKey: reviewKey });
  qc.setQueryData(sessionKey, { role: null, ended: err.code === 'unauthenticated' ? 'session' : err.code.replace('link_', '') });
}

// The live stream is the main signal; this slow poll only covers a dropped stream.
export function useReview() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: reviewKey,
    queryFn: async () => {
      try {
        return await call('/p');
      } catch (err) {
        if (isSignedOut(err)) signOutLocally(qc, err);
        throw err;
      }
    },
    refetchInterval: 60000,
    retry: (n, err) => !isSignedOut(err) && n < 2
  });
}

// Every write answers with the full snapshot, which replaces the cached one.
export function useAction({ onError } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = 'POST', body }) => call(`/p${path}`, { method, body }),
    onSuccess: (snap) => qc.setQueryData(reviewKey, snap),
    onError: (err) => {
      if (isSignedOut(err)) return signOutLocally(qc, err);
      if (err.code === 'stale_version' || err.code === 'not_awaiting' || err.code === 'decided') {
        qc.invalidateQueries({ queryKey: reviewKey });
      }
      onError?.(err);
    }
  });
}

// ---- files ----
export const MAX_FILE = 25 * 1024 * 1024;
// Message files live apart from item files and are served from their own route.
export const fileUrl = (f, download = false) => `/api/p/${f.chat ? 'chat/' : ''}files/${f.id}${download ? '?download=1' : ''}`;

// One file as raw bytes. XHR rather than fetch, for upload progress. The name and the
// real type travel in headers; the body is always octet-stream so nothing parses it.
function sendFile(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', path);
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    x.setRequestHeader('x-file-type', file.type || 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300) resolve(data);
      else reject(new ApiError(x.status, data.error || 'server_error', data.message || 'Upload failed'));
    };
    x.onerror = () => reject(new ApiError(0, 'offline', 'Could not reach the server. Check your connection and try again.'));
    x.send(file);
  });
}

// Uploads files to an item one at a time. progress({ index, total, name, fraction })
// fires as bytes go out. Resolves with the files that failed and why.
export function useUpload() {
  const qc = useQueryClient();
  // With a feedback id the files go onto that feedback entry (clients); without, onto the item (team).
  return async (no, files, progress, feedbackId) => {
    const path = feedbackId ? `/api/p/items/${no}/feedback/${feedbackId}/files` : `/api/p/items/${no}/files`;
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.size > MAX_FILE) { failed.push({ name: file.name, message: 'larger than 25 MB' }); continue; }
      if (!file.size) { failed.push({ name: file.name, message: 'empty' }); continue; }
      progress?.({ index: i, total: files.length, name: file.name, fraction: 0 });
      try {
        const snap = await sendFile(path, file, (fraction) => progress?.({ index: i, total: files.length, name: file.name, fraction }));
        qc.setQueryData(reviewKey, snap);
      } catch (err) {
        if (isSignedOut(err)) { signOutLocally(qc, err); throw err; }
        failed.push({ name: file.name, message: err.message });
      }
    }
    return failed;
  };
}

// A message file goes up before the message, staged: only its uploader sees it until
// the message is sent with its id. unstage takes one back.
export const stageChatFile = (file, onProgress) => {
  if (file.size > MAX_FILE) return Promise.reject(new ApiError(413, 'too_large', `${file.name} is larger than 25 MB`));
  if (!file.size) return Promise.reject(new ApiError(400, 'invalid', `${file.name} is empty`));
  return sendFile('/api/p/chat/files', file, onProgress).then((r) => r.file);
};
export const unstageChatFile = (id) => fetch(`/api/p/chat/files/${id}`, {
  method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}'
}).catch(() => {});

// Listens for "something changed" from the server and refetches this viewer's own
// snapshot. The stream carries no data, so privacy rules stay on the server.
// Presence and typing arrive on the same stream and live only in memory.
// typing keys: 'team' on a client page, the client's link id on the team's page.
const TYPING_MS = 5000;
const IDLE_MS = 3 * 60 * 1000;
// presence: team 'online' | 'away' | 'offline', teamSeen (ISO, when offline), and on the
// team's page clients { [linkId]: 'online' | 'away' } for clients with a page open.
let live = { presence: { team: 'offline', teamSeen: null, clients: {} }, typing: {} };
const subs = new Set();
const setLive = (next) => { live = next; for (const f of subs) f(); };
export const useLive = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => live);

export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === 'undefined') return undefined;
    // One id per open page, so its heartbeat and goodbye reach its own stream.
    const sid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);
    // Away: the tab is hidden, or nobody has touched the page for IDLE_MS.
    let lastInput = Date.now();
    const isAway = () => document.visibilityState === 'hidden' || Date.now() - lastInput > IDLE_MS;
    let away = isAway();
    const report = () => call('/p/presence', { method: 'POST', body: { sid, away } }).catch(() => {});
    const recheck = () => {
      if (isAway() === away) return;
      away = !away;
      report();
    };
    const used = () => { lastInput = Date.now(); if (away) recheck(); };
    const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
    for (const ev of INPUT) window.addEventListener(ev, used, { passive: true });
    document.addEventListener('visibilitychange', recheck);
    const idle = setInterval(recheck, 15000);
    const es = new EventSource(`/api/p/stream?sid=${sid}${away ? '&away=1' : ''}`);
    const beat = setInterval(report, 20000);
    const bye = () => navigator.sendBeacon?.('/api/p/presence', new Blob([JSON.stringify({ sid, gone: true })], { type: 'application/json' }));
    window.addEventListener('pagehide', bye);
    const refresh = () => qc.invalidateQueries({ queryKey: reviewKey });
    let opened = false;
    es.addEventListener('change', refresh);
    // After a reconnect, catch up on anything missed while the stream was down.
    es.addEventListener('open', () => { if (opened) refresh(); opened = true; });
    // After a reconnect the stream starts as active; restate the real state.
    es.addEventListener('open', () => { if (away) report(); });
    es.addEventListener('presence', (e) => setLive({ ...live, presence: { teamSeen: null, clients: {}, ...JSON.parse(e.data) } }));
    es.addEventListener('typing', (e) => {
      const t = JSON.parse(e.data);
      const key = t.from ? String(t.from) : 'team';
      const typing = { ...live.typing };
      if (t.stop) delete typing[key];
      else typing[key] = Date.now() + TYPING_MS;
      setLive({ ...live, typing });
    });
    // Drop indicators whose sender went quiet without a stop (closed tab, lost network).
    const sweep = setInterval(() => {
      const now = Date.now();
      const stale = Object.entries(live.typing).filter(([, until]) => until <= now);
      if (!stale.length) return;
      const typing = { ...live.typing };
      for (const [k] of stale) delete typing[k];
      setLive({ ...live, typing });
    }, 1000);
    return () => {
      es.close();
      clearInterval(sweep);
      clearInterval(beat);
      clearInterval(idle);
      for (const ev of INPUT) window.removeEventListener(ev, used);
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('pagehide', bye);
      bye();
    };
  }, [qc]);
}

// Tells the other side this viewer is typing: at most one signal every 2.5 s while
// keys go down, and a stop when the message is sent, the box empties or the
// recipients change. to: the team's recipients ('all' or link ids); none for a client.
export function useTypingSignal(to) {
  const last = useRef(0);
  const target = useRef(to);
  const signal = (stop) => call('/p/chat/typing', { method: 'POST', body: { to: target.current, stop } }).catch(() => {});
  const stop = () => { if (last.current) { last.current = 0; signal(true); } };
  useEffect(() => {
    if (target.current !== to) { stop(); target.current = to; }
  }, [to]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    ping: (value) => {
      if (!value.trim()) return stop();
      if (Date.now() - last.current < 2500) return;
      last.current = Date.now();
      signal(false);
    },
    stop
  };
}

// Marks a conversation read while it is on screen, including what arrives meanwhile.
// A client reads theirs; the team names the client, or several for a group view.
export function useChatRead(chat, { thread, when = true } = {}) {
  const qc = useQueryClient();
  const threads = thread == null ? null : [].concat(thread);
  const pending = threads ? threads.reduce((n, t) => n + (chat.threadUnread?.[t] || 0), 0) : chat.unread;
  const key = threads ? threads.join(',') : '';
  useEffect(() => {
    if (!when || !pending) return;
    call('/p/chat/read', { method: 'POST', body: threads ? { thread: threads } : {} })
      .then((snap) => qc.setQueryData(reviewKey, snap))
      .catch(() => {});
  }, [pending, when, key, qc]); // eslint-disable-line react-hooks/exhaustive-deps
}

// Marks an item read while it is open: its decisions and feedback, or with
// scope 'feedback' the feedback alone.
export function useMarkRead(item, { scope, when = true } = {}) {
  const qc = useQueryClient();
  const pending = scope === 'feedback' ? item.feedbackUnread : (item.unread || 0) + (item.feedbackUnread || 0);
  useEffect(() => {
    if (!when || !pending) return;
    call(`/p/items/${item.no}/read`, { method: 'POST', body: { scope } })
      .then((snap) => qc.setQueryData(reviewKey, snap))
      .catch(() => {});
  }, [item.no, pending, when, scope, qc]);
}
