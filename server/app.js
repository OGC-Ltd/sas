import express from 'express';
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mailReady, sendMail, accessEmail, signInEmail, teamInviteEmail, MailError } from './mail.js';
import { tx, createClientLink, newCode, normaliseCode, linkStatus, adminDigits, DAY, DEFAULT_DAYS, projectLines } from './db.js';

// The shipment stages SAS Logistics reports on, in order. Fixed: SAS picks one per
// shipment and cannot rename them. A shipment's progress is its place in this list.
export const STAGES = [
  'Origin Loading & Port Handling',
  'Export Customs Clearance',
  'Vessel Departure',
  'Ocean Transit (Main Carriage)',
  'Receiving',
  'Manifest Submission',
  'Document Submission',
  'Verification & Inspection',
  'Tax Assessment',
  'Payment of Duties & Fees',
  'Customs Release Order',
  'Delivery Order & Port Clearance',
  'Final Port Exit & Destination Transit'
];
export const CURRENCIES = ['TZS', 'USD'];
const MAX_CHARGES = 30;
const stagePct = (s) => Math.round(((STAGES.indexOf(s) + 1) / STAGES.length) * 100);
const MAX_TEXT = 4000;
const ITEM_UNDO_MS = 30 * 1000;
const COOKIE = 'pm_sid';
// Sessions stay on until logout. Browsers cap a cookie at 400 days, so that is the ceiling.
const SESSION_MAX_AGE = 400 * 24 * 60 * 60;
// Six digits are guessable without a limit: lock a link after 5 wrong codes and
// an address after 10, for 15 minutes.
const LOCK_MS = 15 * 60 * 1000;
const MAX_LINK_FAILS = 5;
const MAX_IP_FAILS = 10;
// Team sign-in by email: a code lasts 10 minutes and survives 5 wrong tries; one
// address gets a new code at most every 30 seconds, one network at most 10 per 15 minutes.
const SIGNIN_CODE_MS = 10 * 60 * 1000;
const SIGNIN_TRIES = 5;
const SIGNIN_RESEND_MS = 30 * 1000;
const MAX_IP_SENDS = 10;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const cleanEmail = (v) => String(v ?? '').trim().toLowerCase();
// Attachments: up to 25 MB each and 30 per item.
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 30;
// Chat: up to 10 files on one message, and one message reaches at most 200 clients.
const MAX_CHAT_FILES = 10;
const MAX_RECIPIENTS = 200;
// Types a browser can show safely in the viewer. Anything else, including HTML and
// SVG (which can carry script), is only ever served as a download.
const VIEWABLE = {
  'application/pdf': 'application/pdf',
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'text/plain': 'text/plain; charset=utf-8',
  'text/csv': 'text/plain; charset=utf-8',
  'text/markdown': 'text/plain; charset=utf-8'
};
const contentDisposition = (kind, name) => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

function purgeExpiredItems(db, filesDir) {
  const expired = db.prepare(`SELECT id FROM items
                              WHERE deleted_at IS NOT NULL
                                AND julianday(deleted_at) <= julianday('now', '-30 seconds')`).all();
  for (const { id } of expired) {
    const files = db.prepare('SELECT stored FROM files WHERE item_id = ?').all(id);
    for (const file of files) {
      try {
        unlinkSync(join(filesDir, file.stored));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    tx(db, () => {
      db.prepare('DELETE FROM reads WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM events WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM files WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM feedback WHERE item_id = ?').run(id);
      // Keep the item number reserved, but erase the item and its review data.
      db.prepare(`UPDATE items SET title = '', site = '', info = '', stage = '',
                  pct = 0, status = 'draft', version = 0, submitted_at = NULL, change_note = '',
                  start_date = NULL, finish_date = NULL, eta = NULL, charges = '[]'
                  WHERE id = ?`).run(id);
    });
  }
}

const text = (v, field, { required = true, max = MAX_TEXT } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new HttpError(400, 'invalid', `${field} is required`);
  if (s.length > max) throw new HttpError(400, 'invalid', `${field} is too long`);
  return s;
};
const stage = (v) => {
  if (!STAGES.includes(v)) throw new HttpError(400, 'invalid', 'Pick a stage from the list');
  return v;
};
// A calendar day, YYYY-MM-DD, or nothing.
const day = (v, field) => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new HttpError(400, 'invalid', `${field} must be a date`);
  }
  return v;
};
// Taxes and charges due on a shipment: a name, an amount and its currency. Information
// only; nothing is paid through the platform.
const charges = (v) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new HttpError(400, 'invalid', 'Charges must be a list');
  if (v.length > MAX_CHARGES) throw new HttpError(400, 'invalid', `Add up to ${MAX_CHARGES} charges`);
  return v.map((c) => {
    const name = text(c?.name, 'Charge name', { max: 120 });
    const amount = Number(c?.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e13) throw new HttpError(400, 'invalid', `Enter an amount for ${name}`);
    const currency = CURRENCIES.includes(c?.currency) ? c.currency : null;
    if (!currency) throw new HttpError(400, 'invalid', `Pick TZS or USD for ${name}`);
    return { name, amount: Math.round(amount * 100) / 100, currency };
  });
};

function itemRow(r) {
  return {
    no: r.no, site: r.site, title: r.title, info: r.info, stage: r.stage, pct: r.pct,
    startDate: r.start_date, finishDate: r.finish_date, eta: r.eta, charges: JSON.parse(r.charges || '[]'),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
function fileRow(f) {
  return { id: f.id, name: f.name, type: f.type, size: f.size, at: f.created_at, viewable: !!VIEWABLE[f.type] };
}
function linkRow(l) {
  return {
    id: l.id, label: l.label, token: l.token, code: `R-${l.code}`, status: linkStatus(l),
    createdAt: l.created_at, expiresAt: l.expires_at, revokedAt: l.revoked_at, lastUsedAt: l.last_used_at
  };
}
// What one viewer may see of an event. The team sees everything, labelled by thread.
// A client sees broadcasts, version history and their own thread; another client's
// decision shows only as an outcome, with no name or reason.
function eventFor(e, role, linkId) {
  const row = {
    id: e.id, version: e.version, kind: e.kind, author: e.author, decision: e.decision,
    text: e.text, undone: !!e.undone, at: e.created_at
  };
  if (role === 'admin') return { ...row, thread: e.link_id ?? null, threadLabel: e.link_id ? e.link_label : null };
  if (e.kind === 'submitted') return row;
  if (e.link_id === null) return { ...row, broadcast: e.author === 'team' };
  if (e.link_id === linkId) return { ...row, mine: e.author === 'client' };
  if (e.kind === 'decision') return { ...row, text: '', other: true };
  return null;
}
// Messages this viewer may see, with their files, and what is unread. A client sees
// their own conversation and messages to every client. The team sees everything; a
// message sent to several clients is one row per client, tied by batch, and unread is
// counted per client conversation.
function chatFor(db, projectId, role, linkId) {
  const rows = db.prepare(`SELECT m.*, l.label AS link_label FROM messages m LEFT JOIN links l ON l.id = m.link_id
                           WHERE m.project_id = ? ${role === 'admin' ? '' : 'AND (m.link_id IS NULL OR m.link_id = ?)'} ORDER BY m.id`)
    .all(...(role === 'admin' ? [projectId] : [projectId, linkId]));
  const clearThrough = {};
  if (role === 'admin') {
    for (const row of db.prepare(`SELECT thread, through_message_id FROM chat_clears WHERE project_id = ?
                                  UNION ALL
                                  SELECT thread, through_message_id FROM chat_inbox_reset_threads WHERE project_id = ?`).all(projectId, projectId)) {
      clearThrough[row.thread] = Math.max(clearThrough[row.thread] || 0, row.through_message_id);
    }
  }
  const files = {};
  for (const f of db.prepare('SELECT * FROM message_files WHERE project_id = ? AND staged_by IS NULL ORDER BY id').all(projectId)) {
    (files[f.batch] ||= []).push(messageFileRow(f));
  }
  const marks = new Map(db.prepare('SELECT viewer, last_message_id FROM message_reads WHERE project_id = ?').all(projectId)
    .map((r) => [r.viewer, r.last_message_id]));
  const threadUnread = {};
  let unread = 0;
  const messages = rows.map((m) => {
    const row = { id: m.id, author: m.author, text: m.text, at: m.created_at, files: files[m.batch] || [] };
    if (role === 'admin') {
      if (m.author === 'client' && m.id > Math.max(marks.get(`admin@${m.link_id}`) || 0, clearThrough[String(m.link_id)] || 0)) {
        threadUnread[m.link_id] = (threadUnread[m.link_id] || 0) + 1;
        unread += 1;
      }
      return { ...row, batch: m.batch, thread: m.link_id ?? null, threadLabel: m.link_id ? m.link_label : null, sentBy: m.sent_by || null };
    }
    if (m.author === 'team' && m.id > (marks.get(`link:${linkId}`) || 0)) unread += 1;
    return { ...row, broadcast: m.link_id === null };
  });
  if (role !== 'admin') return { messages, unread };
  const resetAvailable = !!db.prepare('SELECT 1 FROM chat_inbox_reset_threads WHERE project_id = ? LIMIT 1').get(projectId);
  return { messages, unread, threadUnread, clearThrough, resetAvailable };
}
function activityRow(a) {
  return { id: a.id, by: a.actor, action: a.action, detail: a.detail, at: a.created_at };
}
function messageFileRow(f) {
  return { ...fileRow(f), chat: true };
}

export const viewerOf = (role, linkId) => (role === 'admin' ? 'admin' : `link:${linkId}`);

export function snapshot(db, projectId, role, linkId = null) {
  const project = db.prepare('SELECT id, title, update_label, source_note FROM projects WHERE id = ?').get(projectId);
  const items = db.prepare('SELECT * FROM items WHERE project_id = ? AND deleted_at IS NULL ORDER BY no').all(projectId);
  const events = db.prepare(`SELECT e.*, i.no, l.label AS link_label FROM events e
                             JOIN items i ON i.id = e.item_id LEFT JOIN links l ON l.id = e.link_id
                             WHERE i.project_id = ? AND i.deleted_at IS NULL ORDER BY e.id`).all(projectId);
  // Read marks on items, one per viewer and item: decisions and feedback.
  const viewer = viewerOf(role, linkId);
  const marks = db.prepare('SELECT item_id, last_event_id, last_feedback_id FROM reads WHERE viewer = ?').all(viewer);
  const mark = new Map(marks.map((r) => [r.item_id, r]));
  const readAt = (itemId) => mark.get(itemId)?.last_event_id || 0;
  const readFeedback = (itemId) => mark.get(itemId)?.last_feedback_id || 0;
  // Files: the team's review files per item, feedback files per entry.
  const files = {};
  const feedbackFiles = {};
  for (const f of db.prepare(`SELECT f.* FROM files f JOIN items i ON i.id = f.item_id
                              WHERE i.project_id = ? AND i.deleted_at IS NULL ORDER BY f.id`).all(projectId)) {
    if (f.feedback_id) (feedbackFiles[f.feedback_id] ||= []).push(fileRow(f));
    else (files[f.item_id] ||= []).push(fileRow(f));
  }
  const byNo = {};
  const unread = {};
  for (const e of events) {
    const row = eventFor(e, role, linkId);
    if (!row) continue;
    (byNo[e.no] ||= []).push(row);
    // Unread on an item = what the other side did since this viewer last opened it
    // (for the team, a client's decision).
    const fromOther = role === 'admin' ? e.author === 'client' : e.author === 'team';
    if (fromOther && e.kind !== 'submitted' && !e.undone && e.id > readAt(e.item_id)) unread[e.no] = (unread[e.no] || 0) + 1;
  }
  const feedbackUnread = {};
  // Feedback: the team sees every client's, a client only their own.
  const feedback = {};
  const fbRows = db.prepare(`SELECT fb.*, i.no, l.label AS link_label FROM feedback fb
                             JOIN items i ON i.id = fb.item_id LEFT JOIN links l ON l.id = fb.link_id
                             WHERE i.project_id = ? AND i.deleted_at IS NULL ${role === 'admin' ? '' : 'AND fb.link_id = ?'} ORDER BY fb.id`)
    .all(...(role === 'admin' ? [projectId] : [projectId, linkId]));
  for (const fb of fbRows) {
    const row = { id: fb.id, version: fb.version, text: fb.text, links: JSON.parse(fb.links), at: fb.created_at, files: feedbackFiles[fb.id] || [] };
    (feedback[fb.no] ||= []).push(role === 'admin' ? { ...row, thread: fb.link_id, from: fb.link_label } : { ...row, mine: true });
    // New feedback counts as unread for the team, like a new message.
    if (role === 'admin' && fb.id > readFeedback(fb.item_id)) feedbackUnread[fb.no] = (feedbackUnread[fb.no] || 0) + 1;
  }
  // The team sees who changed each shipment, newest first (the last 50 per shipment).
  const history = {};
  if (role === 'admin') {
    for (const a of db.prepare(`SELECT * FROM (SELECT a.*, ROW_NUMBER() OVER (PARTITION BY a.item_id ORDER BY a.id DESC) AS n
                                FROM activity a WHERE a.project_id = ? AND a.item_id IS NOT NULL) WHERE n <= 50 ORDER BY id DESC`).all(projectId)) {
      (history[a.item_id] ||= []).push(activityRow(a));
    }
  }
  // Every shipping line on the list, with or without shipments.
  const lines = projectLines(db, projectId);
  const sites = lines.map((l) => l.name);
  for (const i of items) if (!sites.includes(i.site)) sites.push(i.site);
  const out = {
    role,
    project: { title: project.title, updateLabel: project.update_label, sourceNote: project.source_note },
    sites,
    stages: STAGES,
    currencies: CURRENCIES,
    items: items.map((r) => ({
      ...itemRow(r), unread: unread[r.no] || 0, events: byNo[r.no] || [], files: files[r.id] || [], feedback: feedback[r.no] || [],
      ...(role === 'admin' ? { feedbackUnread: feedbackUnread[r.no] || 0, history: history[r.id] || [] } : {})
    })),
    chat: chatFor(db, projectId, role, linkId)
  };
  if (role === 'admin') {
    out.mail = mailReady();
    // The whole log, newest first; the last 300 changes.
    out.activity = db.prepare(`SELECT a.*, i.title AS item_title, i.no AS item_no FROM activity a LEFT JOIN items i ON i.id = a.item_id
                               WHERE a.project_id = ? ORDER BY a.id DESC LIMIT 300`).all(projectId)
      .map((a) => ({ ...activityRow(a), item: a.item_id ? { no: a.item_no, title: a.item_title } : null }));
    out.team = db.prepare('SELECT email, added_by AS addedBy, created_at AS addedAt FROM team_members WHERE project_id = ? ORDER BY email').all(projectId);
    out.lines = lines.map((l) => ({ id: l.id, name: l.name, count: items.filter((i) => i.site === l.name).length }));
    out.links = db.prepare("SELECT * FROM links WHERE project_id = ? AND role = 'client' ORDER BY id DESC")
      .all(projectId).map(linkRow);
    out.deletedItems = db.prepare(`SELECT no, title, site, deleted_at AS deletedAt,
                                   strftime('%Y-%m-%dT%H:%M:%fZ', deleted_at, '+30 seconds') AS undoUntil
                                   FROM items WHERE project_id = ? AND deleted_at IS NOT NULL
                                   AND julianday(deleted_at) > julianday('now', '-30 seconds') ORDER BY deleted_at DESC`)
      .all(projectId);
  }
  return out;
}

const hash = (t) => createHash('sha256').update(t).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// Wrong-code counters, kept in memory: a restart clears them, which is acceptable here.
function limiter() {
  const fails = new Map();
  return {
    lockedUntil(key) {
      const f = key && fails.get(key);
      if (!f) return 0;
      if (f.until > Date.now()) return f.until;
      if (f.until || Date.now() - f.first > LOCK_MS) fails.delete(key);
      return 0;
    },
    fail(key, max) {
      if (!key) return;
      const now = Date.now();
      let f = fails.get(key);
      if (!f || now - f.first > LOCK_MS) f = { first: now, n: 0, until: 0 };
      f.n += 1;
      if (f.n >= max) f.until = now + LOCK_MS;
      fails.set(key, f);
      if (fails.size > 10000) for (const [k, v] of fails) if (v.until < now && now - v.first > LOCK_MS) fails.delete(k);
    },
    clear(key) { if (key) fails.delete(key); }
  };
}

const LINK_ENDED = {
  expired: 'This link has expired. Ask SAS Logistics to extend it.',
  revoked: 'This link has been turned off. Ask SAS Logistics for a new one.'
};

export function createApp(db, { webDist, filesDir = mkdtempSync(join(tmpdir(), 'pm-files-')), secureCookies = process.env.COOKIE_SECURE === '1' } = {}) {
  mkdirSync(filesDir, { recursive: true });
  const cleanupExpiredItems = () => {
    try {
      purgeExpiredItems(db, filesDir);
    } catch (e) {
      console.error('Could not permanently delete expired items', e);
    }
  };
  const itemCleanup = setInterval(cleanupExpiredItems, 1000);
  itemCleanup.unref();
  // The backup code: one the team reset to earlier (before email sign-in), else ADMIN_CODE.
  // The team signs in with email; this is for whoever runs the server, when email is down.
  const envAdmin = adminDigits();
  const adminCode = () => db.prepare('SELECT admin_code FROM projects ORDER BY id LIMIT 1').get()?.admin_code || envAdmin;
  // An empty team list starts from TEAM_EMAILS plus whoever last reset the old team code.
  // Only when empty, so someone removed in the app never comes back on a restart.
  for (const p of db.prepare('SELECT id, admin_email FROM projects').all()) {
    if (db.prepare('SELECT 1 FROM team_members WHERE project_id = ?').get(p.id)) continue;
    const seed = [...(process.env.TEAM_EMAILS || '').split(/[,;\s]+/), p.admin_email].map(cleanEmail).filter((e) => EMAIL_RE.test(e));
    for (const e of new Set(seed)) db.prepare("INSERT OR IGNORE INTO team_members (project_id, email, added_by) VALUES (?, ?, 'setup')").run(p.id, e);
  }
  const onTeam = (email) => db.prepare('SELECT project_id FROM team_members WHERE email = ? ORDER BY project_id LIMIT 1').get(email);
  // Sign-in codes waiting to be entered, kept in memory: a restart just means asking again.
  const signInCodes = new Map();
  const limits = limiter();
  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy every request arrives from the proxy, so the wrong-code limit
  // would lock everyone out together. TRUST_PROXY names how many hops (or which addresses) to trust.
  const proxy = process.env.TRUST_PROXY;
  if (proxy) app.set('trust proxy', /^\d+$/.test(proxy) ? Number(proxy) : proxy);
  app.use(express.json({ limit: '64kb' }));
  app.use((req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // Writes must be JSON. A cross-site form cannot send that without a CORS preflight,
  // so the session cookie cannot be ridden from another site. A file upload is raw
  // bytes instead, and carries an X-File-Name header, which needs the same preflight.
  const isUpload = (req) => req.method === 'POST' && /^\/p\/(items\/\d+\/(feedback\/\d+\/)?files|chat\/files)$/.test(req.path) && !!req.get('x-file-name');
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isUpload(req) && !req.is('application/json')) {
      return next(new HttpError(415, 'unsupported', 'Send JSON'));
    }
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ---- sessions ----
  const setCookie = (res, value, maxAge) => res.append('Set-Cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`);
  const endSession = (id) => db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND ended_at IS NULL").run(id);
  const endLinkSessions = (linkId) => db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE link_id = ? AND ended_at IS NULL").run(linkId);
  const startSession = (res, { role, projectId, linkId = null, email = null }) => {
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, role, project_id, link_id, email) VALUES (?, ?, ?, ?, ?)').run(hash(token), role, projectId, linkId, email);
    setCookie(res, token, SESSION_MAX_AGE);
  };
  const loadSession = (req) => {
    const t = readCookie(req, COOKIE);
    return t && db.prepare(`SELECT s.*, l.token AS link_token, l.label AS link_label, l.active, l.expires_at
                             FROM sessions s LEFT JOIN links l ON l.id = s.link_id
                             WHERE s.token_hash = ?`).get(hash(t));
  };
  // A client session lives only as long as its link: revoked or expired ends it.
  const checkSession = (req, res) => {
    const s = loadSession(req);
    if (!s) return { session: null };
    // An ended session still says why, when its link is the reason.
    if (s.ended_at) {
      const st = s.role === 'client' ? linkStatus(s) : 'active';
      return { session: null, ended: st === 'active' ? null : st };
    }
    if (s.role === 'client') {
      const st = linkStatus(s);
      if (st !== 'active') {
        endSession(s.id);
        setCookie(res, '', 0);
        return { session: null, ended: st };
      }
    }
    if (Date.now() - Date.parse(s.last_seen_at) > 5 * 60 * 1000) {
      db.prepare("UPDATE sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(s.id);
      if (s.link_id) db.prepare("UPDATE links SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(s.link_id);
    }
    return { session: s };
  };
  const sessionBody = (s) => ({
    role: s.role,
    email: s.role === 'admin' ? s.email || null : null,
    link: s.role === 'client' ? { token: s.link_token, label: s.link_label, expiresAt: s.expires_at } : null
  });

  app.get('/api/auth/session', (req, res) => {
    const { session, ended } = checkSession(req, res);
    res.json(session ? sessionBody(session) : { role: null, ended: ended || null });
  });

  // The admin code opens the admin view from anywhere; a client code only opens the
  // link it belongs to, so the link and the code are both needed.
  app.post('/api/auth/login', (req, res, next) => {
    try {
      const ipKey = `ip:${req.ip}`;
      const token = typeof req.body?.token === 'string' ? req.body.token.slice(0, 64) : '';
      const linkKey = token && `link:${token}`;
      const until = Math.max(limits.lockedUntil(ipKey), limits.lockedUntil(linkKey));
      if (until) {
        const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        throw new HttpError(429, 'too_many_attempts', `Too many wrong codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
      }
      const code = normaliseCode(req.body?.code);
      if (!code) throw new HttpError(400, 'invalid', 'Enter the 6 digits of your code.');

      const old = loadSession(req);
      // endSession is a no-op on an already ended row.
      if (same(code, adminCode())) {
        const project = db.prepare('SELECT id FROM projects ORDER BY id LIMIT 1').get();
        if (!project) throw new HttpError(503, 'no_project', 'There is no project yet.');
        limits.clear(ipKey);
        if (old) endSession(old.id);
        startSession(res, { role: 'admin', projectId: project.id });
        return res.json({ role: 'admin', email: null, link: null });
      }
      if (!token) {
        limits.fail(ipKey, MAX_IP_FAILS);
        throw new HttpError(401, 'need_link', 'That code didn’t work. RAI: open the link SAS Logistics sent you, then enter its code.');
      }
      const link = db.prepare("SELECT * FROM links WHERE token = ? AND role = 'client'").get(token);
      if (!link) {
        limits.fail(ipKey, MAX_IP_FAILS);
        throw new HttpError(404, 'link_inactive', 'This link isn’t recognised. Ask SAS Logistics for your current link.');
      }
      if (!same(code, link.code || '')) {
        limits.fail(ipKey, MAX_IP_FAILS);
        limits.fail(linkKey, MAX_LINK_FAILS);
        throw new HttpError(401, 'wrong_code', 'That code doesn’t match this link. Check it and try again.');
      }
      const st = linkStatus(link);
      if (st !== 'active') throw new HttpError(403, `link_${st}`, LINK_ENDED[st]);
      limits.clear(ipKey);
      limits.clear(linkKey);
      if (old) endSession(old.id);
      db.prepare("UPDATE links SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(link.id);
      startSession(res, { role: 'client', projectId: link.project_id, linkId: link.id });
      res.json({ role: 'client', link: { token: link.token, label: link.label, expiresAt: link.expires_at } });
    } catch (e) {
      next(e);
    }
  });

  // Team sign-in, step 1: email a code to an address on the team list. The answer is the
  // same whether or not the address is on the list, so the list cannot be guessed from here.
  app.post('/api/auth/email/start', async (req, res, next) => {
    try {
      if (!mailReady()) throw new HttpError(503, 'mail_off', 'Email sign-in is not set up on this server. Use the backup code.');
      const email = cleanEmail(req.body?.email);
      if (!email) throw new HttpError(400, 'invalid', 'Enter your work email.');
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'invalid', `Check ${email}.`);
      const sendKey = `send:${req.ip}`;
      if (limits.lockedUntil(sendKey)) throw new HttpError(429, 'too_many_attempts', 'Too many codes asked for. Try again in 15 minutes.');
      const prev = signInCodes.get(email);
      if (prev && Date.now() - prev.sentAt < SIGNIN_RESEND_MS) {
        const secs = Math.ceil((SIGNIN_RESEND_MS - (Date.now() - prev.sentAt)) / 1000);
        throw new HttpError(429, 'too_soon', `A code was just sent. You can ask for another in ${secs} seconds.`);
      }
      limits.fail(sendKey, MAX_IP_SENDS);
      // A stranger's address gets an entry too, so the resend wait gives nothing away.
      if (!onTeam(email)) signInCodes.set(email, { hash: hash(randomBytes(16).toString('hex')), until: Date.now() + SIGNIN_CODE_MS, tries: 0, sentAt: Date.now() });
      else {
        const code = String(randomInt(0, 1000000)).padStart(6, '0');
        const base = (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
        try {
          await sendMail({ to: [email], ...signInEmail(code, `${base}/signin`), category: 'sign-in' });
        } catch (e) {
          if (e instanceof MailError) throw new HttpError(502, 'mail_failed', e.message);
          throw e;
        }
        signInCodes.set(email, { hash: hash(code), until: Date.now() + SIGNIN_CODE_MS, tries: 0, sentAt: Date.now() });
        if (signInCodes.size > 1000) for (const [k, v] of signInCodes) if (v.until < Date.now()) signInCodes.delete(k);
      }
      res.json({ email });
    } catch (e) {
      next(e);
    }
  });

  // Step 2: the code from the email opens the team view as that person.
  app.post('/api/auth/email/verify', (req, res, next) => {
    try {
      const ipKey = `ip:${req.ip}`;
      const until = limits.lockedUntil(ipKey);
      if (until) {
        const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        throw new HttpError(429, 'too_many_attempts', `Too many wrong codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
      }
      const email = cleanEmail(req.body?.email);
      const code = String(req.body?.code ?? '').replace(/\D/g, '');
      if (code.length !== 6) throw new HttpError(400, 'invalid', 'Enter the 6 digits from the email.');
      const pending = signInCodes.get(email);
      if (!pending || pending.until < Date.now()) {
        signInCodes.delete(email);
        throw new HttpError(401, 'code_expired', 'That code has expired. Ask for a new one.');
      }
      if (!same(hash(code), pending.hash)) {
        limits.fail(ipKey, MAX_IP_FAILS);
        pending.tries += 1;
        if (pending.tries >= SIGNIN_TRIES) {
          signInCodes.delete(email);
          throw new HttpError(401, 'code_expired', 'Too many wrong tries. Ask for a new code.');
        }
        throw new HttpError(401, 'wrong_code', 'That code doesn’t match. Check the email and try again.');
      }
      signInCodes.delete(email);
      const member = onTeam(email);
      if (!member) throw new HttpError(403, 'not_on_team', 'This email is no longer on the team list.');
      limits.clear(ipKey);
      const old = loadSession(req);
      if (old) endSession(old.id);
      startSession(res, { role: 'admin', projectId: member.project_id, email });
      res.json({ role: 'admin', email, link: null });
    } catch (e) {
      next(e);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const s = loadSession(req);
    if (s && !s.ended_at) endSession(s.id);
    setCookie(res, '', 0);
    res.json({ ok: true });
  });

  const api = express.Router();

  api.use((req, res, next) => {
    const { session, ended } = checkSession(req, res);
    if (!session) {
      return next(ended
        ? new HttpError(401, `link_${ended}`, LINK_ENDED[ended])
        : new HttpError(401, 'unauthenticated', 'Sign in to continue.'));
    }
    req.projectId = session.project_id;
    req.role = session.role;
    req.linkId = session.link_id;
    req.sessionId = session.id;
    // Who a team change is recorded against: the member's email, or the backup code.
    req.actor = session.role === 'admin' ? session.email || 'backup code' : null;
    next();
  });
  api.use((req, res, next) => {
    try {
      purgeExpiredItems(db, filesDir);
      next();
    } catch (e) {
      next(e);
    }
  });

  // ---- live updates, presence and typing ----
  // Each open page holds one stream. "change" only says something moved; every page
  // then refetches its own snapshot, so nothing private travels over the stream.
  // Presence and typing follow the thread rules: a client only ever hears about the
  // team, never about other clients.
  const streams = new Set();
  // A stream can end between a broadcast being planned and written (a revoke, a closed
  // tab); writing to it then would throw and take the process down, so skip it.
  const send = (st, event, data) => {
    if (st.res.writableEnded || st.res.destroyed) return;
    st.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const inProject = (projectId) => [...streams].filter((st) => st.projectId === projectId);
  const notify = (projectId) => { for (const st of inProject(projectId)) send(st, 'change', {}); };
  // One identity (the team, or one client link) is online while any of its pages is in
  // use, away while every page it has open is hidden or idle, offline with none open.
  const stateOf = (list) => (!list.length ? 'offline' : list.some((st) => !st.away) ? 'online' : 'away');
  const pushPresence = (projectId) => {
    const all = inProject(projectId);
    const team = stateOf(all.filter((st) => st.role === 'admin'));
    const teamSeen = team === 'offline' ? db.prepare('SELECT team_seen_at FROM projects WHERE id = ?').get(projectId)?.team_seen_at ?? null : null;
    const clients = {};
    for (const id of new Set(all.filter((st) => st.role === 'client').map((st) => st.linkId))) {
      clients[id] = stateOf(all.filter((st) => st.linkId === id));
    }
    for (const st of all) send(st, 'presence', st.role === 'admin' ? { team, teamSeen, clients } : { team, teamSeen });
  };
  // The moment the last page of an identity closes is its exact "Last active".
  const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const recordLeft = (st) => {
    const rest = inProject(st.projectId);
    if (st.role === 'admin' && !rest.some((x) => x.role === 'admin')) {
      db.prepare(`UPDATE projects SET team_seen_at = ${NOW} WHERE id = ?`).run(st.projectId);
    }
    if (st.role === 'client' && !rest.some((x) => x.linkId === st.linkId)) {
      db.prepare(`UPDATE links SET last_used_at = ${NOW} WHERE id = ?`).run(st.linkId);
      // The team's link list carries that time, so its pages refetch.
      for (const x of rest) if (x.role === 'admin') send(x, 'change', {});
    }
  };
  // Presence cannot trust the connection alone: a proxy can keep the server side of a
  // closed tab open. Each page beats every 20 s and says goodbye when it closes; one
  // silent for 75 s is dropped.
  const BEAT_TIMEOUT = 75 * 1000;
  const drop = (st) => {
    if (!streams.delete(st)) return;
    st.res.end();
    recordLeft(st);
    pushPresence(st.projectId);
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const st of [...streams]) if (now - st.beat > BEAT_TIMEOUT) drop(st);
  }, 15 * 1000);
  sweep.unref();

  // A revoked link or a new code also drops that client's open pages.
  const closeLinkStreams = (linkId) => {
    for (const st of [...streams]) if (st.linkId === linkId) drop(st);
  };
  api.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 5000\n\n');
    const sid = typeof req.query.sid === 'string' ? req.query.sid.slice(0, 64) : null;
    const st = { res, sid, sessionId: req.sessionId, projectId: req.projectId, role: req.role, linkId: req.linkId, beat: Date.now(), away: req.query.away === '1' };
    streams.add(st);
    pushPresence(req.projectId);
    const beat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 25000);
    req.on('close', () => {
      clearInterval(beat);
      drop(st);
    });
  });

  // Heartbeat from an open page with whether it is away, or { gone: true } when it closes.
  // The page also posts at once when it turns away or back, so the change shows promptly.
  api.post('/presence', (req, res) => {
    const sid = typeof req.body.sid === 'string' ? req.body.sid : null;
    for (const st of [...streams]) {
      if (!sid || st.sid !== sid || st.sessionId !== req.sessionId) continue;
      if (req.body.gone === true) { drop(st); continue; }
      st.beat = Date.now();
      const away = req.body.away === true;
      if (away !== st.away) {
        st.away = away;
        pushPresence(st.projectId);
      }
    }
    res.status(204).end();
  });

  const only = (role) => (req, res, next) => (req.role === role ? next() : next(new HttpError(403, 'forbidden')));

  const findItem = (req) => {
    const no = Number(req.params.no);
    const it = Number.isInteger(no) && db.prepare('SELECT * FROM items WHERE project_id = ? AND no = ? AND deleted_at IS NULL').get(req.projectId, no);
    if (!it) throw new HttpError(404, 'not_found', 'Shipment not found');
    return it;
  };
  const touch = (id, fields) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')},
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  };
  const markItemUpdated = (id) => db.prepare("UPDATE items SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(id);
  const respond = (req, res) => res.json(snapshot(db, req.projectId, req.role, req.linkId));
  // The activity log: every team change, against the person who made it.
  const log = (req, action, detail = '', itemId = null) => db
    .prepare('INSERT INTO activity (project_id, item_id, actor, action, detail) VALUES (?, ?, ?, ?, ?)')
    .run(req.projectId, itemId, req.actor || 'unknown', action, detail);
  const handle = (fn) => (req, res, next) => {
    try {
      tx(db, () => fn(req, res));
      notify(req.projectId);
      respond(req, res);
    } catch (e) {
      next(e);
    }
  };
  // A team message goes to every client ('all': one row, no thread), or to the clients
  // named (one row in each client's own thread, so each sees only their copy).
  const recipients = (req) => {
    const to = req.body.to;
    if (to === 'all') return [null];
    const ids = [...new Set((Array.isArray(to) ? to : [to]).map(Number))];
    const known = db.prepare("SELECT 1 FROM links WHERE id = ? AND project_id = ? AND role = 'client'");
    if (!ids.length || ids.length > MAX_RECIPIENTS || ids.some((id) => !Number.isInteger(id) || !known.get(id, req.projectId))) {
      throw new HttpError(400, 'invalid', 'Choose who the message is for');
    }
    return ids;
  };
  // Files this viewer uploaded for the message they are about to send.
  const stagedFiles = (req) => {
    const ids = req.body.files;
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids) || ids.length > MAX_CHAT_FILES) throw new HttpError(400, 'invalid', `Attach up to ${MAX_CHAT_FILES} files`);
    const get = db.prepare('SELECT id FROM message_files WHERE id = ? AND project_id = ? AND staged_by = ?');
    return [...new Set(ids.map(Number))].map((id) => {
      const f = Number.isInteger(id) && get.get(id, req.projectId, viewerOf(req.role, req.linkId));
      if (!f) throw new HttpError(400, 'invalid', 'An attachment is missing. Attach it again.');
      return f.id;
    });
  };

  api.get('/', (req, res) => respond(req, res));

  // Opening an item marks it read for this viewer: 'feedback' reads the team's feedback
  // list, no scope reads the whole item (decisions and feedback). No broadcast: it
  // changes nothing anyone else sees.
  api.post('/items/:no/read', (req, res, next) => {
    try {
      const it = findItem(req);
      const scope = req.body?.scope;
      const last = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM events WHERE item_id = ?').get(it.id).id;
      const lastFeedback = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM feedback WHERE item_id = ?').get(it.id).id;
      db.prepare(`INSERT INTO reads (viewer, item_id, last_event_id, last_feedback_id) VALUES (?, ?, ?, ?)
                  ON CONFLICT (viewer, item_id) DO UPDATE SET last_event_id = MAX(last_event_id, excluded.last_event_id),
                                                              last_feedback_id = MAX(last_feedback_id, excluded.last_feedback_id)`)
        .run(viewerOf(req.role, req.linkId), it.id, scope === 'feedback' ? 0 : last, lastFeedback);
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // ---- messages ----
  // Messaging stands apart from items. A client writes to the team; the team writes to
  // one client, several (each gets a private copy in their own conversation), or every
  // client. A message may be only files: they are uploaded first, then sent with it.
  api.post('/chat/messages', handle((req) => {
    const attached = stagedFiles(req);
    const body = text(req.body.text, 'Message', { required: !attached.length });
    const batch = randomBytes(8).toString('hex');
    const add = db.prepare('INSERT INTO messages (project_id, link_id, author, text, batch, sent_by) VALUES (?, ?, ?, ?, ?, ?)');
    if (req.role === 'client') add.run(req.projectId, req.linkId, 'client', body, batch, null);
    else for (const linkId of recipients(req)) add.run(req.projectId, linkId, 'team', body, batch, req.actor);
    const take = db.prepare('UPDATE message_files SET batch = ?, staged_by = NULL WHERE id = ?');
    for (const id of attached) take.run(batch, id);
  }));

  // Clearing a conversation only hides its existing messages from the team's inbox.
  // A thread clear also hides broadcasts in that conversation; a new message is shown
  // after the saved boundary. Clients retain their complete history.
  api.post('/chat/clear', only('admin'), handle((req) => {
    const raw = req.body?.thread;
    let thread;
    let latest;
    if (raw === 'all') {
      thread = 'all';
      latest = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND link_id IS NULL')
        .get(req.projectId).id;
    } else {
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'invalid', 'Name a conversation');
      if (!db.prepare("SELECT 1 FROM links WHERE id = ? AND project_id = ? AND role = 'client'").get(id, req.projectId)) {
        throw new HttpError(404, 'not_found', 'Conversation not found');
      }
      thread = String(id);
      latest = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND (link_id = ? OR link_id IS NULL)')
        .get(req.projectId, id).id;
    }
    db.prepare(`INSERT INTO chat_clears (project_id, thread, through_message_id) VALUES (?, ?, ?)
                ON CONFLICT (project_id, thread) DO UPDATE SET through_message_id = MAX(through_message_id, excluded.through_message_id)`)
      .run(req.projectId, thread, latest);
  }));

  api.delete('/chat/clear/:thread', only('admin'), handle((req) => {
    const thread = req.params.thread === 'all' ? 'all' : String(Number(req.params.thread));
    if (thread !== 'all' && (!Number.isSafeInteger(Number(thread)) || Number(thread) < 1)) {
      throw new HttpError(400, 'invalid', 'Name a conversation');
    }
    const result = db.prepare('DELETE FROM chat_clears WHERE project_id = ? AND thread = ?').run(req.projectId, thread);
    if (!result.changes) throw new HttpError(404, 'not_found', 'Cleared conversation not found');
  }));

  api.delete('/chat/reset', only('admin'), handle((req) => {
    const result = db.prepare('DELETE FROM chat_inbox_reset_threads WHERE project_id = ?').run(req.projectId);
    if (!result.changes) throw new HttpError(404, 'not_found', 'There is no inbox reset to undo');
  }));

  // Typing signals are not stored. A client's reach only the team; the team's reach
  // the clients they are writing to.
  api.post('/chat/typing', (req, res, next) => {
    try {
      const stop = req.body.stop === true;
      if (req.role === 'client') {
        for (const st of inProject(req.projectId)) if (st.role === 'admin') send(st, 'typing', { from: req.linkId, stop });
      } else {
        const to = recipients(req);
        const all = to.includes(null);
        for (const st of inProject(req.projectId)) {
          if (st.role === 'client' && (all || to.includes(st.linkId))) send(st, 'typing', { stop });
        }
      }
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });

  // Reading: a client reads their conversation; the team names the client (or several,
  // for a group view) whose conversation is on screen.
  api.post('/chat/read', (req, res, next) => {
    try {
      const last = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ?').get(req.projectId).id;
      const save = db.prepare(`INSERT INTO message_reads (project_id, viewer, last_message_id) VALUES (?, ?, ?)
                  ON CONFLICT (project_id, viewer) DO UPDATE SET last_message_id = MAX(last_message_id, excluded.last_message_id)`);
      if (req.role === 'client') save.run(req.projectId, viewerOf('client', req.linkId), last);
      else {
        const threads = [].concat(req.body?.thread ?? []).map(Number);
        if (!threads.length || threads.length > MAX_RECIPIENTS || threads.some((t) => !Number.isInteger(t))) throw new HttpError(400, 'invalid', 'Name the conversation');
        for (const t of threads) save.run(req.projectId, `admin@${t}`, last);
      }
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // ---- shipments (SAS team) ----
  // A shipment is an item: site = shipping line, title = consignment number (typed by
  // SAS, unique among live shipments), info = status update for the client.
  // No stage is skipped: a new shipment starts at stage 1, and an edit moves it at most
  // one stage forward. Going back (to correct a mistake) is allowed.
  const shipment = (b, projectId, exceptId = 0, prevStage = null) => {
    const consignment = text(b.title, 'Consignment number', { max: 60 });
    const clash = db.prepare(`SELECT no FROM items WHERE project_id = ? AND deleted_at IS NULL AND id != ?
                              AND lower(title) = lower(?)`).get(projectId, exceptId, consignment);
    if (clash) throw new HttpError(409, 'duplicate', `Consignment ${consignment} is already on the tracker`);
    const st = stage(b.stage ?? STAGES[0]);
    const from = prevStage == null ? -1 : Math.max(0, STAGES.indexOf(prevStage));
    if (STAGES.indexOf(st) > from + 1) {
      throw new HttpError(400, 'stage_skipped', prevStage == null
        ? `A new shipment starts at stage 1, ${STAGES[0]}`
        : `Finish stage ${from + 1}, ${STAGES[from]}, first: the next stage is ${STAGES[from + 1]}`);
    }
    const start = day(b.startDate, 'Start date');
    const finish = day(b.finishDate, 'Finish date');
    if (start && finish && finish < start) throw new HttpError(400, 'invalid', 'The finish date is before the start date');
    const eta = day(b.eta, 'ETA');
    if (start && eta && eta < start) throw new HttpError(400, 'invalid', 'The ETA is before the start date');
    return {
      site: lineName(projectId, b.site), title: consignment,
      info: text(b.info, 'Status', { required: false }), stage: st, pct: stagePct(st),
      start_date: start, finish_date: finish, eta, charges: JSON.stringify(charges(b.charges))
    };
  };

  // One line per changed field, "Field: before → after", for the activity log.
  const FIELD_LABELS = [['title', 'Consignment'], ['site', 'Shipping line'], ['stage', 'Stage'], ['info', 'Status'],
    ['start_date', 'Start date'], ['finish_date', 'Finish date'], ['eta', 'ETA'], ['charges', 'Charges']];
  const clip = (v) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? (s.length > 80 ? `${s.slice(0, 79)}…` : s) : '—'; };
  const chargeText = (json) => {
    const list = JSON.parse(json || '[]');
    return list.length ? list.map((c) => `${c.name} ${c.currency} ${Number(c.amount).toLocaleString('en-US')}`).join(', ') : '—';
  };
  const shipmentChanges = (before, after) => FIELD_LABELS
    .filter(([k]) => String(before[k] ?? '') !== String(after[k] ?? ''))
    .map(([k, label]) => (k === 'charges'
      ? `${label}: ${clip(chargeText(before.charges))} → ${clip(chargeText(after.charges))}`
      : `${label}: ${clip(before[k])} → ${clip(after[k])}`));

  // ---- shipping lines (SAS team) ----
  // A shipment's line must be on the list; it is stored with the list's spelling.
  const lineName = (projectId, v) => {
    const name = text(v, 'Shipping line', { max: 120 });
    const hit = projectLines(db, projectId).find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new HttpError(400, 'invalid', `${name} is not on the shipping line list. Add it first.`);
    return hit.name;
  };
  const lineClash = (projectId, name, exceptId = 0) => {
    if (projectLines(db, projectId).some((l) => l.id !== exceptId && l.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'duplicate', `${name} is already on the list`);
    }
  };
  const findLine = (req) => {
    const line = projectLines(db, req.projectId).find((l) => l.id === Number(req.params.id));
    if (!line) throw new HttpError(404, 'not_found', 'Shipping line not found');
    return line;
  };

  api.post('/lines', only('admin'), handle((req) => {
    const name = text(req.body.name, 'Shipping line', { max: 120 });
    lineClash(req.projectId, name);
    db.prepare('INSERT INTO shipping_lines (project_id, name) VALUES (?, ?)').run(req.projectId, name);
    log(req, 'Added shipping line', name);
  }));

  // Renaming a line renames it on every shipment too.
  api.patch('/lines/:id', only('admin'), handle((req) => {
    const line = findLine(req);
    const name = text(req.body.name, 'Shipping line', { max: 120 });
    lineClash(req.projectId, name, line.id);
    // handle() already runs this in one transaction.
    db.prepare('UPDATE shipping_lines SET name = ? WHERE id = ?').run(name, line.id);
    db.prepare('UPDATE items SET site = ? WHERE project_id = ? AND site = ?').run(name, req.projectId, line.name);
    if (name !== line.name) log(req, 'Renamed shipping line', `${line.name} → ${name}`);
  }));

  // A line can be removed only once no shipment is on it.
  api.delete('/lines/:id', only('admin'), handle((req) => {
    const line = findLine(req);
    const n = db.prepare('SELECT COUNT(*) AS n FROM items WHERE project_id = ? AND deleted_at IS NULL AND site = ?').get(req.projectId, line.name).n;
    if (n) throw new HttpError(409, 'in_use', `${line.name} still has ${n === 1 ? '1 shipment' : `${n} shipments`}. Move or delete them first.`);
    db.prepare('DELETE FROM shipping_lines WHERE id = ?').run(line.id);
    log(req, 'Removed shipping line', line.name);
  }));

  api.post('/items', only('admin'), handle((req) => {
    const next = db.prepare('SELECT COALESCE(MAX(no), 0) + 1 AS n FROM items WHERE project_id = ?').get(req.projectId).n;
    const now = new Date().toISOString();
    const s = shipment(req.body, req.projectId);
    const { lastInsertRowid } = db.prepare(`INSERT INTO items (project_id, no, site, title, info, stage, pct, start_date, finish_date, eta, charges, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.projectId, next, s.site, s.title, s.info, s.stage, s.pct, s.start_date, s.finish_date, s.eta, s.charges, now, now
    );
    log(req, 'Added shipment', `${s.title} on ${s.site}, at ${s.stage}`, Number(lastInsertRowid));
  }));

  api.delete('/items/:no', only('admin'), handle((req) => {
    const it = findItem(req);
    db.prepare("UPDATE items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(it.id);
    log(req, 'Deleted shipment', it.title, it.id);
  }));

  api.post('/items/:no/restore', only('admin'), handle((req) => {
    const no = Number(req.params.no);
    const it = Number.isInteger(no) && db.prepare('SELECT id FROM items WHERE project_id = ? AND no = ? AND deleted_at IS NOT NULL')
      .get(req.projectId, no);
    if (!it || Date.parse(db.prepare('SELECT deleted_at FROM items WHERE id = ?').get(it.id).deleted_at) + ITEM_UNDO_MS <= Date.now()) {
      throw new HttpError(404, 'not_found', 'Deleted item not found');
    }
    db.prepare("UPDATE items SET deleted_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(it.id);
    log(req, 'Restored shipment', db.prepare('SELECT title FROM items WHERE id = ?').get(it.id).title, it.id);
  }));

  // Every field of a shipment can be corrected, the consignment number included.
  // The log keeps each changed field, before and after; a save that changes nothing logs nothing.
  // The editor saves as people type, so saves by the same person within 5 minutes of their
  // last one fold into that entry: first value → latest value (gone if they undid it all).
  api.patch('/items/:no', only('admin'), handle((req) => {
    const it = findItem(req);
    const next = shipment(req.body, req.projectId, it.id, it.stage);
    touch(it.id, next);
    const last = db.prepare('SELECT * FROM activity WHERE item_id = ? ORDER BY id DESC LIMIT 1').get(it.id);
    const fold = last && last.action === 'Edited shipment' && last.actor === (req.actor || 'unknown') && last.before_state
      && Date.now() - Date.parse(last.created_at) < 5 * 60 * 1000;
    if (fold) {
      const changes = shipmentChanges(JSON.parse(last.before_state), next);
      if (changes.length) {
        db.prepare("UPDATE activity SET detail = ?, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(changes.join('\n'), last.id);
      } else {
        db.prepare('DELETE FROM activity WHERE id = ?').run(last.id);
      }
      return;
    }
    const changes = shipmentChanges(it, next);
    if (!changes.length) return;
    const before = Object.fromEntries(FIELD_LABELS.map(([k]) => [k, it[k]]));
    db.prepare('INSERT INTO activity (project_id, item_id, actor, action, detail, before_state) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.projectId, it.id, req.actor || 'unknown', 'Edited shipment', changes.join('\n'), JSON.stringify(before));
  }));

  // ---- files ----
  // The SAS team attaches documents to a shipment; the client can open or download them.
  // The name, type and bytes of a raw upload. Nothing typed ever becomes a path.
  const rawFile = (req) => {
    let name;
    try { name = decodeURIComponent(req.get('x-file-name')); } catch { name = ''; }
    name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, 200);
    if (!name) throw new HttpError(400, 'invalid', 'The file needs a name');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!body.length) throw new HttpError(400, 'invalid', `${name} is empty`);
    const declared = String(req.get('x-file-type') || '').toLowerCase();
    const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(declared) ? declared : 'application/octet-stream';
    return { name, type, body };
  };
  const saveUpload = (req, res, next) => {
    let stored = null;
    try {
      const it = findItem(req);
      const { name, type, body } = rawFile(req);
      const count = db.prepare('SELECT COUNT(*) AS n FROM files WHERE item_id = ? AND feedback_id IS NULL').get(it.id).n;
      if (count >= MAX_FILES) throw new HttpError(409, 'too_many_files', `A shipment can hold ${MAX_FILES} files. Remove one first.`);
      stored = randomBytes(16).toString('hex');
      writeFileSync(join(filesDir, stored), body);
      db.prepare('INSERT INTO files (item_id, name, type, size, stored) VALUES (?, ?, ?, ?, ?)').run(it.id, name, type, body.length, stored);
      markItemUpdated(it.id);
      log(req, 'Attached file', name, it.id);
      stored = null;
      notify(req.projectId);
      respond(req, res);
    } catch (e) {
      if (stored) try { unlinkSync(join(filesDir, stored)); } catch { /* never written */ }
      next(e);
    }
  };
  const raw = express.raw({ type: () => true, limit: MAX_FILE });
  api.post('/items/:no/files', only('admin'), raw, saveUpload);
  // A message file goes up before its message, staged: only its uploader sees it. It
  // answers with the file alone and tells nobody.
  api.post('/chat/files', raw, (req, res, next) => {
    let stored = null;
    try {
      const { name, type, body } = rawFile(req);
      const stager = viewerOf(req.role, req.linkId);
      // Uploads abandoned a day ago (a closed tab) give way to new ones.
      for (const o of db.prepare("SELECT id, stored FROM message_files WHERE staged_by = ? AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").all(stager)) {
        db.prepare('DELETE FROM message_files WHERE id = ?').run(o.id);
        try { unlinkSync(join(filesDir, o.stored)); } catch { /* already gone */ }
      }
      const count = db.prepare('SELECT COUNT(*) AS n FROM message_files WHERE project_id = ? AND staged_by = ?').get(req.projectId, stager).n;
      if (count >= MAX_CHAT_FILES) throw new HttpError(409, 'too_many_files', `A message can carry ${MAX_CHAT_FILES} files.`);
      stored = randomBytes(16).toString('hex');
      writeFileSync(join(filesDir, stored), body);
      const { lastInsertRowid } = db.prepare('INSERT INTO message_files (project_id, staged_by, name, type, size, stored) VALUES (?, ?, ?, ?, ?, ?)')
        .run(req.projectId, stager, name, type, body.length, stored);
      stored = null;
      res.status(201).json({ file: messageFileRow(db.prepare('SELECT * FROM message_files WHERE id = ?').get(lastInsertRowid)) });
    } catch (e) {
      if (stored) try { unlinkSync(join(filesDir, stored)); } catch { /* never written */ }
      next(e);
    }
  });
  const findMessageFile = (req) => {
    const id = Number(req.params.id);
    const f = Number.isInteger(id) && db.prepare('SELECT * FROM message_files WHERE id = ? AND project_id = ?').get(id, req.projectId);
    if (!f) throw new HttpError(404, 'not_found', 'File not found');
    if (f.staged_by && f.staged_by !== viewerOf(req.role, req.linkId)) throw new HttpError(404, 'not_found', 'File not found');
    // A sent file opens for whoever can see its message: the team, or a client it reached.
    if (!f.staged_by && req.role === 'client'
      && !db.prepare('SELECT 1 FROM messages WHERE batch = ? AND (link_id IS NULL OR link_id = ?)').get(f.batch, req.linkId)) {
      throw new HttpError(404, 'not_found', 'File not found');
    }
    return f;
  };
  // Takes back a staged file before the message goes.
  api.delete('/chat/files/:id', (req, res, next) => {
    try {
      const f = findMessageFile(req);
      if (!f.staged_by) throw new HttpError(404, 'not_found', 'File not found');
      db.prepare('DELETE FROM message_files WHERE id = ?').run(f.id);
      try { unlinkSync(join(filesDir, f.stored)); } catch { /* already gone */ }
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });
  api.get('/chat/files/:id', (req, res, next) => {
    try {
      serveFile(req, res, next, findMessageFile(req));
    } catch (e) {
      next(e);
    }
  });

  const findFile = (req) => {
    const id = Number(req.params.id);
    const f = Number.isInteger(id) && db.prepare(`SELECT f.*, i.no FROM files f JOIN items i ON i.id = f.item_id
                                                  WHERE f.id = ? AND i.project_id = ? AND i.deleted_at IS NULL`).get(id, req.projectId);
    if (!f) throw new HttpError(404, 'not_found', 'File not found');
    if (f.feedback_id && req.role === 'client') {
      const owner = db.prepare('SELECT link_id FROM feedback WHERE id = ?').get(f.feedback_id)?.link_id;
      if (owner !== req.linkId) throw new HttpError(404, 'not_found', 'File not found');
    }
    return f;
  };

  api.delete('/items/:no/files/:id', only('admin'), (req, res, next) => {
    try {
      const f = findFile(req);
      if (f.no !== Number(req.params.no) || f.feedback_id) throw new HttpError(404, 'not_found', 'File not found');
      db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
      markItemUpdated(f.item_id);
      log(req, 'Removed file', f.name, f.item_id);
      try { unlinkSync(join(filesDir, f.stored)); } catch { /* already gone */ }
      notify(req.projectId);
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // Viewable types open inline in the viewer; ?download=1, or any other type, downloads.
  // Item files and message files are served the same way.
  function serveFile(req, res, next, f) {
    const view = VIEWABLE[f.type];
    const inline = !!view && req.query.download !== '1';
    res.set({
      'Content-Type': inline ? view : view || 'application/octet-stream',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', f.name),
      'Cache-Control': 'private, no-store'
    });
    // Images and text cannot run anything, and the sandbox makes sure. A PDF is left
    // out because the browser's PDF viewer refuses to run inside a sandbox.
    if (inline && f.type !== 'application/pdf') res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.sendFile(join(filesDir, f.stored), { cacheControl: false, lastModified: false }, (err) => {
      if (err && !res.headersSent) next(new HttpError(404, 'not_found', 'File not found'));
    });
  }
  api.get('/files/:id', (req, res, next) => {
    try {
      serveFile(req, res, next, findFile(req));
    } catch (e) {
      next(e);
    }
  });

  // ---- client access (admin) ----
  const findLink = (req) => {
    const id = Number(req.params.id);
    const l = Number.isInteger(id) && db.prepare("SELECT * FROM links WHERE id = ? AND project_id = ? AND role = 'client'").get(id, req.projectId);
    if (!l) throw new HttpError(404, 'not_found', 'Link not found');
    return l;
  };
  const days = (v, fallback) => {
    const n = v === undefined || v === null || v === '' ? fallback : Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new HttpError(400, 'invalid', 'Choose between 1 and 365 days');
    return n;
  };

  api.post('/links', only('admin'), handle((req) => {
    const label = text(req.body.label, 'Client name', { max: 80 });
    const n = days(req.body.days, DEFAULT_DAYS);
    createClientLink(db, req.projectId, { label, days: n });
    log(req, 'Created client access', `${label}, for ${n} day${n === 1 ? '' : 's'}`);
  }));

  // Extend by a number of days from the later of now and the current expiry, or set
  // an exact last day (YYYY-MM-DD, valid to the end of that day).
  api.post('/links/:id/expiry', only('admin'), handle((req) => {
    const l = findLink(req);
    let until;
    if (req.body.until) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.body.until)) throw new HttpError(400, 'invalid', 'Pick a date');
      until = Date.parse(`${req.body.until}T23:59:59.999Z`);
      if (!Number.isFinite(until) || until <= Date.now()) throw new HttpError(400, 'invalid', 'Pick a date in the future');
    } else {
      const from = Math.max(Date.now(), Date.parse(l.expires_at) || 0);
      until = from + days(req.body.days, DEFAULT_DAYS) * DAY;
    }
    db.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(new Date(until).toISOString(), l.id);
    log(req, 'Changed client access expiry', `${l.label}: ${String(l.expires_at || '—').slice(0, 10)} → ${new Date(until).toISOString().slice(0, 10)}`);
  }));

  api.post('/links/:id/revoke', only('admin'), handle((req) => {
    const l = findLink(req);
    db.prepare("UPDATE links SET active = 0, revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(l.id);
    endLinkSessions(l.id);
    closeLinkStreams(l.id);
    log(req, 'Turned off client access', l.label);
  }));

  // Reactivating an expired link also gives it a fresh 30 days.
  api.post('/links/:id/reactivate', only('admin'), handle((req) => {
    const l = findLink(req);
    const expired = !l.expires_at || Date.parse(l.expires_at) <= Date.now();
    const expires = expired ? new Date(Date.now() + DEFAULT_DAYS * DAY).toISOString() : l.expires_at;
    db.prepare('UPDATE links SET active = 1, revoked_at = NULL, expires_at = ? WHERE id = ?').run(expires, l.id);
    log(req, 'Turned on client access', l.label);
  }));

  // A new code signs the client out; they sign in again with the new one.
  api.post('/links/:id/code', only('admin'), handle((req) => {
    const l = findLink(req);
    db.prepare('UPDATE links SET code = ? WHERE id = ?').run(newCode(), l.id);
    endLinkSessions(l.id);
    closeLinkStreams(l.id);
    log(req, 'Gave client a new code', l.label);
  }));

  // Email a client their link and code (Mailtrap). Outside handle(): no transaction is
  // held open while the mail service answers, and nothing in the database changes.
  const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
  api.post('/links/:id/email', only('admin'), async (req, res, next) => {
    try {
      const l = findLink(req);
      if (!mailReady()) throw new HttpError(503, 'mail_off', 'Email is not set up on this server.');
      if (linkStatus(l) !== 'active') throw new HttpError(409, 'link_ended', 'Reactivate or renew this link before sharing it.');
      const raw = Array.isArray(req.body.to) ? req.body.to : String(req.body.to || '').split(/[,;\s]+/);
      const to = [...new Set(raw.map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
      if (!to.length) throw new HttpError(400, 'invalid', 'Enter the email address to send it to.');
      if (to.length > 10) throw new HttpError(400, 'invalid', 'Send to 10 addresses or fewer at a time.');
      const bad = to.filter((e) => e.length > 254 || !EMAIL.test(e));
      if (bad.length) throw new HttpError(400, 'invalid', `Check ${bad.join(', ')}.`);
      const base = (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const msg = accessEmail({ label: l.label, code: `R-${l.code}`, expiresAt: l.expires_at }, `${base}/c/${l.token}`);
      try {
        await sendMail({ to, ...msg });
      } catch (e) {
        if (e instanceof MailError) throw new HttpError(502, 'mail_failed', e.message);
        throw e;
      }
      log(req, 'Emailed client access', `${l.label} to ${to.join(', ')}`);
      res.json({ sent: to });
    } catch (e) {
      next(e);
    }
  });

  // ---- the team list (admin) ----
  // Anyone on the team can add a colleague by email; they get a short note saying so.
  // Adding never fails because of email: the person can sign in either way.
  api.post('/team', only('admin'), async (req, res, next) => {
    try {
      const email = cleanEmail(req.body.email);
      if (!email) throw new HttpError(400, 'invalid', 'Enter the email address to add.');
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'invalid', `Check ${email}.`);
      if (db.prepare('SELECT 1 FROM team_members WHERE project_id = ? AND email = ?').get(req.projectId, email)) {
        throw new HttpError(409, 'exists', `${email} is already on the team.`);
      }
      const by = loadSession(req)?.email || null;
      db.prepare('INSERT INTO team_members (project_id, email, added_by) VALUES (?, ?, ?)').run(req.projectId, email, by);
      log(req, 'Added team member', email);
      let invited = false;
      if (mailReady()) {
        const base = (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
        try {
          await sendMail({ to: [email], ...teamInviteEmail(by, `${base}/signin`), category: 'team-invite' });
          invited = true;
        } catch (e) {
          if (!(e instanceof MailError)) throw e;
        }
      }
      res.json({ ...snapshot(db, req.projectId, req.role, req.linkId), added: { email, invited } });
    } catch (e) {
      next(e);
    }
  });

  // Removing someone signs them out everywhere at once. Nobody removes themselves, so
  // the list cannot be emptied from inside (the backup code still works if it were).
  api.post('/team/remove', only('admin'), handle((req) => {
    const email = cleanEmail(req.body.email);
    if (email && email === loadSession(req)?.email) throw new HttpError(400, 'self', 'You can’t remove yourself. Ask a colleague to do it.');
    const gone = db.prepare('DELETE FROM team_members WHERE project_id = ? AND email = ?').run(req.projectId, email);
    if (!gone.changes) throw new HttpError(404, 'not_found', `${email || 'That email'} is not on the team.`);
    db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE role = 'admin' AND email = ? AND ended_at IS NULL").run(email);
    signInCodes.delete(email);
    log(req, 'Removed team member', email);
  }));

  app.use('/api/p', api);

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  if (webDist && existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get('*', (req, res) => res.sendFile(join(webDist, 'index.html')));
  }

  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid', message: 'Bad JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'Files can be up to 25 MB each' });
    console.error(err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong' });
  });

  return app;
}
