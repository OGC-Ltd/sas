import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mailReady, sendMail, personCodeEmail, teamCodeEmail, noticesEmail, MailError } from './mail.ts';
import type { NoticeShipment } from './mail.ts';
import { tx, createClientLink, newCode, normaliseCode, linkStatus, adminDigits, DAY, DEFAULT_DAYS, projectLines } from './db.ts';
import type { LineRow } from './db.ts';
import type {
  ActivityRow, EventRow, FeedbackRow, FileRow, ItemRow, LinkRow, MessageFileRow, MessageRow, NotificationRow, PersonRow, ProjectRow, SessionRow
} from './rows.ts';
import type {
  ActivityEntry, Charge, Chat, ChatMessage, ClientLink, DocKind, Feedback, FileInfo, ImportResult, ImportRow, Item, LinkStatus, Notice, NoticeKind, Notices,
  LiveTrack, PresencePayload, PresenceState, Rate, ReviewEvent, Role, Session, Snapshot, StageEntry, Tracking, CarrierTracking, Voyage
} from '../shared/api.ts';
import { MAX_TRACK_REF, formatTrack, parseTrack, refKey } from '../shared/track.ts';
import { darToday, fees, stageClocks } from '../shared/fees.ts';
import { whereNow } from '../shared/where.ts';
import { fxRates, startFx } from './fx.ts';
import { Ship24Error, carrierNumber, courierOf, courierOfNumber, lookupShip24 } from './ship24.ts';

// The shipment stages SAS Logistics reports on, in order. Fixed: SAS picks one per
// shipment and cannot rename them. A shipment's progress is its place in this list.
export const STAGES = [
  'Origin & Port Loading',
  'Export Customs Clearance',
  'Vessel Departure',
  'Ocean Transit (Main Carriage)',
  'Receiving',
  'Manifest Submission',
  'Document Submission',
  'Verification & Inspection',
  'Tax Assessment',
  'Payment of Duties & Fees',
  'Physical Verification',
  'Customs Release Order',
  'Delivery Order & Port Clearance',
  'Final Port Exit & Destination Transit'
];
// Stages that were renamed, old name (lower case) to new: an older Excel sheet still imports.
export const STAGE_RENAMES: Record<string, string> = { 'origin loading & port handling': 'Origin & Port Loading' };
export const CURRENCIES = ['TZS', 'USD', 'KES'];
const CHARGE_KINDS = ['tax', 'line'];
const DOC_KINDS = ['bl', 'shipping'];
const MAX_CHARGES = 30;
const stagePct = (s: string) => Math.round(((STAGES.indexOf(s) + 1) / STAGES.length) * 100);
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
// Public tracking: tracking IDs that match nothing, per IP address, before a 15-minute pause.
// 40-bit IDs and 30 tries per quarter hour put guessing one far out of reach.
const MAX_TRACK_MISSES = 30;
// Public lookups of numbers on no shipment go to Ship24 and spend its calls: each answer is
// reused for half an hour, and one IP may make this many in LOCK_MS.
const CARRIER_CACHE_MS = 30 * 60 * 1000;
const MAX_CARRIER_LOOKUPS = 10;
// /client takes a code alone, so it also has one limit for everyone: after 200 wrong
// codes in 15 minutes it waits, while each client's full /c/<token> link still works.
const MAX_CODE_ONLY_FAILS = 200;
// A new code by email (team or client): one address at most every 30 seconds, one
// network at most 10 per 15 minutes.
const SIGNIN_RESEND_MS = 30 * 1000;
const MAX_IP_SENDS = 10;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const cleanEmail = (v: unknown) => String(v ?? '').trim().toLowerCase();
// Attachments: up to 25 MB each and 30 per item.
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 30;
// Chat: up to 10 files on one message, and one message reaches at most 200 clients.
const MAX_CHAT_FILES = 10;
const MAX_RECIPIENTS = 200;
// Types a browser can show safely in the viewer. Anything else, including HTML and
// SVG (which can carry script), is only ever served as a download.
const VIEWABLE: Record<string, string> = {
  'application/pdf': 'application/pdf',
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'text/plain': 'text/plain; charset=utf-8',
  'text/csv': 'text/plain; charset=utf-8',
  'text/markdown': 'text/plain; charset=utf-8'
};
const contentDisposition = (kind: 'inline' | 'attachment', name: string) => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

// Typed reads: node:sqlite returns loose records, these name what a query gives back.
const one = <T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) => db.prepare(sql).get(...params) as T | undefined;
const all = <T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as T[];
// A single number from an aggregate (COUNT, MAX, ...), which always returns one row.
const num = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]) =>
  Object.values(db.prepare(sql).get(...params) as Record<string, number>)[0];

const isNodeError = (e: unknown): e is NodeJS.ErrnoException => e instanceof Error && 'code' in e;

function purgeExpiredItems(db: DatabaseSync, filesDir: string) {
  const expired = all<{ id: number }>(db, `SELECT id FROM items
                              WHERE deleted_at IS NOT NULL
                                AND julianday(deleted_at) <= julianday('now', '-30 seconds')`);
  for (const { id } of expired) {
    const files = all<{ stored: string }>(db, 'SELECT stored FROM files WHERE item_id = ?', id);
    for (const file of files) {
      try {
        unlinkSync(join(filesDir, file.stored));
      } catch (e) {
        if (!isNodeError(e) || e.code !== 'ENOENT') throw e;
      }
    }
    tx(db, () => {
      db.prepare('DELETE FROM reads WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM item_stages WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM events WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM files WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM feedback WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE item_id = ?)').run(id);
      db.prepare('DELETE FROM notifications WHERE item_id = ?').run(id);
      // Keep the item number reserved, but erase the item and its review data.
      db.prepare(`UPDATE items SET title = '', site = '', info = '', stage = '',
                  pct = 0, status = 'draft', version = 0, submitted_at = NULL, change_note = '',
                  start_date = NULL, finish_date = NULL, eta = NULL, charges = '[]',
                  exit_plate = NULL, exit_container = NULL, exit_tag = NULL, location = NULL,
                  demurrage_rate = NULL, demurrage_currency = NULL, storage_rate = NULL, storage_currency = NULL
                  WHERE id = ?`).run(id);
    });
  }
}

const text = (v: unknown, field: string, { required = true, max = MAX_TEXT } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new HttpError(400, 'invalid', `${field} is required`);
  if (s.length > max) throw new HttpError(400, 'invalid', `${field} is too long`);
  return s;
};
const stage = (v: unknown) => {
  if (typeof v !== 'string' || !STAGES.includes(v)) throw new HttpError(400, 'invalid', 'Pick a stage from the list');
  return v;
};
// A calendar day, YYYY-MM-DD, or nothing.
const day = (v: unknown, field: string) => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new HttpError(400, 'invalid', `${field} must be a date`);
  }
  return v;
};
// Charges due on a shipment: a name, an amount, its currency and its kind (taxes and
// duties, or the shipping line's charges). Information only; nothing is paid here.
// A charge saved before kinds existed is a tax.
const charges = (v: unknown) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new HttpError(400, 'invalid', 'Charges must be a list');
  if (v.length > MAX_CHARGES) throw new HttpError(400, 'invalid', `Add up to ${MAX_CHARGES} charges`);
  return v.map((c: { name?: unknown; amount?: unknown; currency?: unknown; kind?: unknown } | null) => {
    const name = text(c?.name, 'Charge name', { max: 120 });
    const amount = Number(c?.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e13) throw new HttpError(400, 'invalid', `Enter an amount for ${name}`);
    const currency = typeof c?.currency === 'string' && CURRENCIES.includes(c.currency) ? c.currency : null;
    if (!currency) throw new HttpError(400, 'invalid', `Pick TZS or USD for ${name}`);
    const kind = c?.kind === undefined || c?.kind === null ? 'tax' : c.kind;
    if (typeof kind !== 'string' || !CHARGE_KINDS.includes(kind)) throw new HttpError(400, 'invalid', `Pick taxes and duties or shipping line for ${name}`);
    return { name, amount: Math.round(amount * 100) / 100, currency, kind };
  });
};
const chargeList = (json: string | null | undefined): Charge[] => (JSON.parse(json || '[]') as Charge[]).map((c) => ({ ...c, kind: c.kind || 'tax' }));

// Port Exit details, each optional. A plate is kept as written in capitals, one space between
// parts (as the tracking tool shows it); a container number is ISO 6346: 4 letters, 7 digits.
const plate = (v: unknown) => {
  const s = text(v, 'Plate number', { required: false, max: 20 }).toUpperCase().replace(/\s+/g, ' ');
  if (s && !/^[A-Z0-9][A-Z0-9 -]*$/.test(s)) throw new HttpError(400, 'invalid', 'A plate number has only letters, digits and spaces');
  return s || null;
};
// A daily demurrage or storage rate: an amount and its currency, or nothing.
const rate = (v: unknown, what: string): Rate | null => {
  if (v === undefined || v === null || v === '') return null;
  const r = v as { amount?: unknown; currency?: unknown };
  if (r.amount === undefined || r.amount === null || r.amount === '') return null;
  const amount = Number(r.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e10) throw new HttpError(400, 'invalid', `Enter the ${what} rate a day as a number`);
  const currency = typeof r.currency === 'string' && CURRENCIES.includes(r.currency) ? r.currency : null;
  if (!currency) throw new HttpError(400, 'invalid', `Pick TZS or USD for the ${what} rate`);
  return { amount: Math.round(amount * 100) / 100, currency };
};
const rateOf = (amount: number | null, currency: string | null): Rate | null => (amount === null || !currency ? null : { amount, currency });
const freeDaysOf = (v: unknown, stageName: string) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 365) throw new HttpError(400, 'invalid', `Free days at ${stageName} must be a whole number from 0 to 365`);
  return n;
};
// The stages a shipment has reached, from its saved rows: a stage with no row has no day yet.
type StageRow = { item_id: number; stage: string; entered_on: string | null; free_days: number | null };
function stageLogFor(r: Pick<ItemRow, 'stage'>, rows: StageRow[]): StageEntry[] {
  const by = new Map(rows.map((x) => [x.stage, x]));
  return STAGES.slice(0, Math.max(0, STAGES.indexOf(r.stage)) + 1)
    .map((s) => ({ stage: s, enteredOn: by.get(s)?.entered_on ?? null, freeDays: by.get(s)?.free_days ?? null }));
}
const container = (v: unknown) => {
  const s = text(v, 'Container number', { required: false, max: 20 }).toUpperCase().replace(/[\s-]/g, '');
  if (s && !/^[A-Z]{4}\d{7}$/.test(s)) throw new HttpError(400, 'invalid', 'A container number is 4 letters and 7 digits, like MSKU1234567');
  return s || null;
};

// A bill of lading number as the carrier prints it: letters and digits (some carriers add
// dashes or slashes), kept in capitals without spaces.
const blNo = (v: unknown) => {
  const s = text(v, 'B/L number', { required: false, max: 40 }).toUpperCase().replace(/\s+/g, '');
  if (s && !/^[A-Z0-9][A-Z0-9/-]*$/.test(s)) throw new HttpError(400, 'invalid', 'A B/L number has only letters and digits, like MEDUAB123456');
  return s || null;
};
// What live tracking follows: the B/L number, and a container number, which is the Port Exit
// container or else the consignment number when that is itself a container number.
const trackBy = (r: Pick<ItemRow, 'bl_number' | 'exit_container' | 'title'>) => {
  const t = r.title.toUpperCase().replace(/[\s-]/g, '');
  return { bl: r.bl_number, container: r.exit_container || (/^[A-Z]{4}\d{7}$/.test(t) ? t : null) };
};
const voyageOfRow = (r: Pick<ItemRow, 'sg_voyage'>): Voyage | null => (r.sg_voyage ? JSON.parse(r.sg_voyage) as Voyage : null);
// Ship24 follows one number: the container number, or the B/L number when there is none.
const trackNumberOf = (by: { bl: string | null; container: string | null }) => by.container ?? by.bl;
const liveTrackOf = (r: ItemRow): LiveTrack =>
  ({ by: trackBy(r), courier: courierOf(r.site), error: r.sg_error, checkedAt: r.sg_checked_at });

function itemRow(r: ItemRow, stageRows: StageRow[]) {
  return {
    stageLog: stageLogFor(r, stageRows),
    demurrageRate: rateOf(r.demurrage_rate, r.demurrage_currency), storageRate: rateOf(r.storage_rate, r.storage_currency),
    no: r.no, site: r.site, title: r.title, info: r.info, stage: r.stage, pct: r.pct,
    startDate: r.start_date, finishDate: r.finish_date, eta: r.eta, charges: chargeList(r.charges),
    exitPlate: r.exit_plate, exitContainer: r.exit_container, exitTag: r.exit_tag, location: r.location, trackCode: r.track_code ?? '',
    blNumber: r.bl_number, voyage: voyageOfRow(r),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
function fileRow(f: FileRow | MessageFileRow): FileInfo {
  const out: FileInfo = { id: f.id, name: f.name, type: f.type, size: f.size, at: f.created_at, viewable: !!VIEWABLE[f.type] };
  if ('kind' in f && f.kind) out.kind = f.kind as DocKind;
  return out;
}
function linkRow(l: LinkRow, people: PersonRow[]): ClientLink {
  return {
    id: l.id, label: l.label, token: l.token, code: `R-${l.code}`, status: linkStatus(l),
    createdAt: l.created_at, expiresAt: l.expires_at, revokedAt: l.revoked_at, lastUsedAt: l.last_used_at,
    people: people.filter((p) => p.link_id === l.id)
      .map((p) => ({ id: p.id, email: p.email, code: `R-${p.code}`, createdAt: p.created_at, lastUsedAt: p.last_used_at, notify: !!p.notify }))
  };
}
// What one viewer may see of an event. The team sees everything, labelled by thread.
// A client sees broadcasts, version history and their own thread; another client's
// decision shows only as an outcome, with no name or reason.
function eventFor(e: EventRow, role: Role, linkId: number | null): ReviewEvent | null {
  const row: ReviewEvent = {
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
function chatFor(db: DatabaseSync, projectId: number, role: Role, linkId: number | null): Chat {
  const rows = all<MessageRow>(db, `SELECT m.*, l.label AS link_label FROM messages m LEFT JOIN links l ON l.id = m.link_id
                           WHERE m.project_id = ? ${role === 'admin' ? '' : 'AND (m.link_id IS NULL OR m.link_id = ?)'} ORDER BY m.id`,
  ...(role === 'admin' ? [projectId] : [projectId, linkId]));
  const clearThrough: Record<string, number> = {};
  if (role === 'admin') {
    const clears = all<{ thread: string; through_message_id: number }>(db, `SELECT thread, through_message_id FROM chat_clears WHERE project_id = ?
                                  UNION ALL
                                  SELECT thread, through_message_id FROM chat_inbox_reset_threads WHERE project_id = ?`, projectId, projectId);
    for (const row of clears) {
      clearThrough[row.thread] = Math.max(clearThrough[row.thread] || 0, row.through_message_id);
    }
  }
  const files: Record<string, FileInfo[]> = {};
  for (const f of all<MessageFileRow>(db, 'SELECT * FROM message_files WHERE project_id = ? AND staged_by IS NULL ORDER BY id', projectId)) {
    (files[f.batch ?? ''] ||= []).push(messageFileRow(f));
  }
  const marks = new Map(all<{ viewer: string; last_message_id: number }>(db, 'SELECT viewer, last_message_id FROM message_reads WHERE project_id = ?', projectId)
    .map((r) => [r.viewer, r.last_message_id]));
  const threadUnread: Record<string, number> = {};
  let unread = 0;
  const messages = rows.map((m): ChatMessage => {
    const row = { id: m.id, author: m.author, text: m.text, at: m.created_at, files: files[m.batch] || [] };
    if (role === 'admin') {
      if (m.author === 'client' && m.id > Math.max(marks.get(`admin@${m.link_id}`) || 0, clearThrough[String(m.link_id)] || 0)) {
        const key = String(m.link_id);
        threadUnread[key] = (threadUnread[key] || 0) + 1;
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
function activityRow(a: ActivityRow): ActivityEntry {
  return { id: a.id, by: a.actor, action: a.action, detail: a.detail, at: a.created_at };
}
function messageFileRow(f: MessageFileRow): FileInfo {
  return { ...fileRow(f), chat: true };
}

export const viewerOf = (role: Role, linkId: number | null) => (role === 'admin' ? 'admin' : `link:${linkId}`);

export function snapshot(db: DatabaseSync, projectId: number, role: Role, linkId: number | null = null): Snapshot {
  const project = one<ProjectRow>(db, 'SELECT id, title, update_label, source_note FROM projects WHERE id = ?', projectId)!;
  const items = all<ItemRow>(db, 'SELECT * FROM items WHERE project_id = ? AND deleted_at IS NULL ORDER BY no', projectId);
  const events = all<EventRow>(db, `SELECT e.*, i.no, l.label AS link_label FROM events e
                             JOIN items i ON i.id = e.item_id LEFT JOIN links l ON l.id = e.link_id
                             WHERE i.project_id = ? AND i.deleted_at IS NULL ORDER BY e.id`, projectId);
  // Read marks on items, one per viewer and item: decisions and feedback.
  const viewer = viewerOf(role, linkId);
  type ReadMark = { item_id: number; last_event_id: number; last_feedback_id: number };
  const marks = all<ReadMark>(db, 'SELECT item_id, last_event_id, last_feedback_id FROM reads WHERE viewer = ?', viewer);
  const mark = new Map(marks.map((r) => [r.item_id, r]));
  const readAt = (itemId: number) => mark.get(itemId)?.last_event_id || 0;
  const readFeedback = (itemId: number) => mark.get(itemId)?.last_feedback_id || 0;
  // Files: the team's review files per item, feedback files per entry.
  const files: Record<number, FileInfo[]> = {};
  const feedbackFiles: Record<number, FileInfo[]> = {};
  for (const f of all<FileRow>(db, `SELECT f.* FROM files f JOIN items i ON i.id = f.item_id
                              WHERE i.project_id = ? AND i.deleted_at IS NULL ORDER BY f.id`, projectId)) {
    if (f.feedback_id) (feedbackFiles[f.feedback_id] ||= []).push(fileRow(f));
    else (files[f.item_id] ||= []).push(fileRow(f));
  }
  const byNo: Record<number, ReviewEvent[]> = {};
  const unread: Record<number, number> = {};
  for (const e of events) {
    const row = eventFor(e, role, linkId);
    if (!row) continue;
    (byNo[e.no] ||= []).push(row);
    // Unread on an item = what the other side did since this viewer last opened it
    // (for the team, a client's decision).
    const fromOther = role === 'admin' ? e.author === 'client' : e.author === 'team';
    if (fromOther && e.kind !== 'submitted' && !e.undone && e.id > readAt(e.item_id)) unread[e.no] = (unread[e.no] || 0) + 1;
  }
  const feedbackUnread: Record<number, number> = {};
  // Feedback: the team sees every client's, a client only their own.
  const feedback: Record<number, Feedback[]> = {};
  const fbRows = all<FeedbackRow>(db, `SELECT fb.*, i.no, l.label AS link_label FROM feedback fb
                             JOIN items i ON i.id = fb.item_id LEFT JOIN links l ON l.id = fb.link_id
                             WHERE i.project_id = ? AND i.deleted_at IS NULL ${role === 'admin' ? '' : 'AND fb.link_id = ?'} ORDER BY fb.id`,
  ...(role === 'admin' ? [projectId] : [projectId, linkId]));
  for (const fb of fbRows) {
    const row: Feedback = { id: fb.id, version: fb.version, text: fb.text, links: JSON.parse(fb.links), at: fb.created_at, files: feedbackFiles[fb.id] || [] };
    (feedback[fb.no] ||= []).push(role === 'admin' ? { ...row, thread: fb.link_id, from: fb.link_label } : { ...row, mine: true });
    // New feedback counts as unread for the team, like a new message.
    if (role === 'admin' && fb.id > readFeedback(fb.item_id)) feedbackUnread[fb.no] = (feedbackUnread[fb.no] || 0) + 1;
  }
  // The team sees who changed each shipment, newest first (the last 50 per shipment).
  const history: Record<number, ActivityEntry[]> = {};
  if (role === 'admin') {
    for (const a of all<ActivityRow>(db, `SELECT * FROM (SELECT a.*, ROW_NUMBER() OVER (PARTITION BY a.item_id ORDER BY a.id DESC) AS n
                                FROM activity a WHERE a.project_id = ? AND a.item_id IS NOT NULL) WHERE n <= 50 ORDER BY id DESC`, projectId)) {
      (history[a.item_id!] ||= []).push(activityRow(a));
    }
  }
  const stageRows: Record<number, StageRow[]> = {};
  for (const x of all<StageRow>(db, `SELECT s.* FROM item_stages s JOIN items i ON i.id = s.item_id
                                     WHERE i.project_id = ? AND i.deleted_at IS NULL`, projectId)) (stageRows[x.item_id] ||= []).push(x);
  // Every shipping line on the list, with or without shipments.
  const lines = projectLines(db, projectId);
  const sites = lines.map((l) => l.name);
  for (const i of items) if (!sites.includes(i.site)) sites.push(i.site);
  const out: Snapshot = {
    role,
    project: { title: project.title, updateLabel: project.update_label, sourceNote: project.source_note },
    sites,
    stages: STAGES,
    currencies: CURRENCIES,
    fx: fxRates(db),
    items: items.map((r): Item => ({
      ...itemRow(r, stageRows[r.id] || []), unread: unread[r.no] || 0, events: byNo[r.no] || [], files: files[r.id] || [], feedback: feedback[r.no] || [],
      ...(role === 'admin' ? { feedbackUnread: feedbackUnread[r.no] || 0, history: history[r.id] || [], liveTrack: liveTrackOf(r) } : {})
    })),
    chat: chatFor(db, projectId, role, linkId)
  };
  if (role === 'admin') {
    out.mail = mailReady();
    // The whole log, newest first; the last 300 changes.
    type LoggedRow = ActivityRow & { item_title: string | null; item_no: number | null };
    out.activity = all<LoggedRow>(db, `SELECT a.*, i.title AS item_title, i.no AS item_no FROM activity a LEFT JOIN items i ON i.id = a.item_id
                               WHERE a.project_id = ? ORDER BY a.id DESC LIMIT 300`, projectId)
      .map((a) => ({ ...activityRow(a), item: a.item_id ? { no: a.item_no!, title: a.item_title ?? '' } : null }));
    out.team = all<{ email: string; addedBy: string | null; addedAt: string; notify: number }>(db,
      'SELECT email, added_by AS addedBy, created_at AS addedAt, notify FROM team_members WHERE project_id = ? ORDER BY email', projectId)
      .map((m) => ({ ...m, notify: !!m.notify }));
    out.lines = lines.map((l) => ({ id: l.id, name: l.name, count: items.filter((i) => i.site === l.name).length }));
    const people = all<PersonRow>(db, `SELECT p.* FROM client_people p JOIN links l ON l.id = p.link_id
                                       WHERE l.project_id = ? ORDER BY p.email`, projectId);
    out.links = all<LinkRow>(db, "SELECT * FROM links WHERE project_id = ? AND role = 'client' ORDER BY id DESC", projectId).map((l) => linkRow(l, people));
    out.deletedItems = all<{ no: number; title: string; site: string; deletedAt: string; undoUntil: string }>(db, `SELECT no, title, site, deleted_at AS deletedAt,
                                   strftime('%Y-%m-%dT%H:%M:%fZ', deleted_at, '+30 seconds') AS undoUntil
                                   FROM items WHERE project_id = ? AND deleted_at IS NOT NULL
                                   AND julianday(deleted_at) > julianday('now', '-30 seconds') ORDER BY deleted_at DESC`, projectId);
  }
  return out;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function readCookie(req: Request, name: string) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// Wrong-code counters, kept in memory: a restart clears them, which is acceptable here.
function limiter() {
  const fails = new Map<string, { first: number; n: number; until: number }>();
  return {
    lockedUntil(key: string | null | false) {
      const f = key && fails.get(key);
      if (!key || !f) return 0;
      if (f.until > Date.now()) return f.until;
      if (f.until || Date.now() - f.first > LOCK_MS) fails.delete(key);
      return 0;
    },
    fail(key: string | null | false, max: number) {
      if (!key) return;
      const now = Date.now();
      let f = fails.get(key);
      if (!f || now - f.first > LOCK_MS) f = { first: now, n: 0, until: 0 };
      f.n += 1;
      if (f.n >= max) f.until = now + LOCK_MS;
      fails.set(key, f);
      if (fails.size > 10000) for (const [k, v] of fails) if (v.until < now && now - v.first > LOCK_MS) fails.delete(k);
    },
    clear(key: string | null | false) { if (key) fails.delete(key); }
  };
}

const LINK_ENDED: Record<Exclude<LinkStatus, 'active'>, string> = {
  expired: 'This link has expired. Ask SAS Logistics to extend it.',
  revoked: 'This link has been turned off. Ask SAS Logistics for a new one.'
};

// An open live-update stream: one per open page.
interface Stream {
  res: Response;
  sid: string | null;
  sessionId: number;
  projectId: number;
  role: Role;
  linkId: number | null;
  beat: number;
  away: boolean;
}


export interface AppOptions {
  // The built web app, served for every non-API path when it exists.
  webDist?: string;
  filesDir?: string;
  secureCookies?: boolean;
  // How long notice emails wait to be gathered into one per person. Default a minute.
  noticeMailMs?: number;
  // ExchangeRate-API key (default FX_KEY) and the fetch it uses; tests give their own.
  fxKey?: string;
  fxFetch?: typeof fetch;
  // The hour, in Dar es Salaam, from which the day's demurrage and storage notices go out.
  chargesHour?: number;
  // Ship24 API key (default SHIP24_API_KEY) and the fetch it uses; tests give their own.
  ship24Key?: string;
  ship24Fetch?: typeof fetch;
}

export function createApp(db: DatabaseSync, { webDist, filesDir = mkdtempSync(join(tmpdir(), 'pm-files-')), secureCookies = process.env.COOKIE_SECURE === '1', noticeMailMs = 60 * 1000, chargesHour = 7,
  fxKey = process.env.FX_KEY || '', fxFetch = fetch, ship24Key = process.env.SHIP24_API_KEY || '', ship24Fetch = fetch }: AppOptions = {}) {
  mkdirSync(filesDir, { recursive: true });
  const cleanupExpiredItems = () => {
    try {
      purgeExpiredItems(db, filesDir);
    } catch (e) {
      console.error('Could not permanently delete expired items', e);
    }
  };
  // Progress follows the stage list, which can grow: bring every shipment's in line.
  {
    const fix = db.prepare('UPDATE items SET pct = ? WHERE stage = ? AND pct != ?');
    for (const s of STAGES) fix.run(stagePct(s), s, stagePct(s));
  }
  const itemCleanup = setInterval(cleanupExpiredItems, 1000);
  itemCleanup.unref();
  // The backup code: one the team reset to earlier (before email sign-in), else ADMIN_CODE.
  // The team signs in with email; this is for whoever runs the server, when email is down.
  const envAdmin = adminDigits();
  const adminCode = () => one<{ admin_code: string | null }>(db, 'SELECT admin_code FROM projects ORDER BY id LIMIT 1')?.admin_code || envAdmin;
  // An empty team list starts from TEAM_EMAILS plus whoever last reset the old team code.
  // Only when empty, so someone removed in the app never comes back on a restart.
  for (const p of all<{ id: number; admin_email: string | null }>(db, 'SELECT id, admin_email FROM projects')) {
    if (db.prepare('SELECT 1 FROM team_members WHERE project_id = ?').get(p.id)) continue;
    const seed = [...(process.env.TEAM_EMAILS || '').split(/[,;\s]+/), p.admin_email].map(cleanEmail).filter((e) => EMAIL_RE.test(e));
    for (const e of new Set(seed)) db.prepare("INSERT OR IGNORE INTO team_members (project_id, email, added_by) VALUES (?, ?, 'setup')").run(p.id, e);
  }
  // The client link a code belongs to. Codes are unique from now on; if two older links
  // share one, the live one wins, and two live ones need the full link to tell apart.
  const byCode = (code: string) => {
    const rows = all<LinkRow>(db, "SELECT * FROM links WHERE role = 'client' AND code = ?", code);
    const live = rows.filter((l) => linkStatus(l) === 'active');
    if (live.length > 1) throw new HttpError(409, 'need_link', 'Open the full link you were sent, then enter its code.');
    return live[0] || rows[0] || null;
  };
  const onTeam = (email: string) => one<{ project_id: number }>(db, 'SELECT project_id FROM team_members WHERE email = ? ORDER BY project_id LIMIT 1', email);
  // When each address last had a team code emailed, for the resend wait.
  const teamSentAt = new Map<string, number>();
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
  const isUpload = (req: Request) => req.method === 'POST' && /^\/p\/(items\/\d+\/(feedback\/\d+\/)?files|chat\/files)$/.test(req.path) && !!req.get('x-file-name');
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isUpload(req) && !req.is('application/json')) {
      return next(new HttpError(415, 'unsupported', 'Send JSON'));
    }
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ---- public tracking ----
  // Anyone with a shipment's tracking ID sees how it is moving, with no sign-in: progress
  // only (see Tracking in shared/api.ts). A reference that is not a tracking ID is looked up
  // as the consignment number, then the B/L number, then the container number (any case,
  // spaces and dashes ignored). That answer leaves the tracking ID out, so knowing a
  // consignment number never hands out the private link. Misses count against the IP.
  // A container or B/L number on no shipment is looked up with the carrier through Ship24
  // and answered as CarrierTracking: answers are reused for half an hour, each IP has a few
  // lookups per quarter hour, and an empty answer is a miss like any other.
  const carrierCache = new Map<string, { at: number; voyage: Voyage }>();
  const carrierLookup = async (number: string, ip: string): Promise<Voyage | null> => {
    const hit = carrierCache.get(number);
    if (hit && Date.now() - hit.at < CARRIER_CACHE_MS) return hit.voyage;
    const key = `carrier:${ip}`;
    if (limits.lockedUntil(key)) throw new HttpError(429, 'too_many_attempts', 'Too many carrier lookups from here. Try again in a few minutes.');
    limits.fail(key, MAX_CARRIER_LOOKUPS);
    let v: Voyage;
    try {
      v = await lookupShip24(ship24Key, { number, courier: courierOfNumber(number), line: '' }, ship24Fetch);
    } catch (e) {
      if (!(e instanceof Ship24Error)) throw e;
      // The plan, the key and its limits are SAS's business, not the visitor's.
      if (e.status === 404 || e.status === 422) return null;
      console.error('Ship24 public lookup failed:', e.status);
      throw new HttpError(503, 'carrier_unavailable', 'The carrier could not be asked just now. Try again later.');
    }
    if (carrierCache.size > 500) carrierCache.clear();
    carrierCache.set(number, { at: Date.now(), voyage: v });
    return v;
  };
  const KEYED = (col: string) => `upper(replace(replace(${col}, ' ', ''), '-', ''))`;
  const byRef = db.prepare(`SELECT * FROM items WHERE deleted_at IS NULL AND (${KEYED('title')} = ?1 OR ${KEYED('bl_number')} = ?1 OR ${KEYED('exit_container')} = ?1)
    ORDER BY ${KEYED('title')} = ?1 DESC, ${KEYED('bl_number')} = ?1 DESC, updated_at DESC LIMIT 1`);
  app.get('/api/track/:code', (req, res, next) => {
    void (async () => {
      const key = `track:${req.ip}`;
      const until = limits.lockedUntil(key);
      if (until) {
        const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        throw new HttpError(429, 'too_many_attempts', `Too many tracking IDs that match nothing. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
      }
      const ref = String(req.params.code || '').trim();
      const code = ref.length <= MAX_TRACK_REF ? parseTrack(ref) : null;
      let r = code ? one<ItemRow>(db, 'SELECT * FROM items WHERE track_code = ? AND deleted_at IS NULL', code) : undefined;
      const byId = !!r;
      if (!r && ref && ref.length <= MAX_TRACK_REF) r = byRef.get(refKey(ref)) as ItemRow | undefined;
      if (!r) {
        const number = refKey(ref);
        const asked = !!ship24Key && !code && carrierNumber(number);
        const v = asked ? await carrierLookup(number, req.ip || '') : null;
        if (v && v.status !== 'UNTRACKED') {
          const body: CarrierTracking = { kind: 'carrier', number, voyage: v };
          return void res.json(body);
        }
        limits.fail(key, MAX_TRACK_MISSES);
        // carrier_not_found: the carrier was asked too, and has nothing for it.
        if (asked) throw new HttpError(404, 'carrier_not_found', 'Nothing matches that, and the carrier has nothing for it either. Check the number.');
        throw new HttpError(404, 'not_found', 'Nothing matches that. Check the tracking ID or consignment number.');
      }
      const log = stageLogFor(r, all<StageRow>(db, 'SELECT * FROM item_stages WHERE item_id = ?', r.id));
      const body: Tracking = {
        code: byId ? r.track_code! : '', consignment: r.title, line: r.site, stages: STAGES, stage: r.stage,
        log: log.map(({ stage: s, enteredOn }) => ({ stage: s, enteredOn })),
        status: r.info, location: r.location, startDate: r.start_date, finishDate: r.finish_date, eta: r.eta, updatedAt: r.updated_at,
        // The voyage, without the container numbers.
        voyage: (() => { const v = voyageOfRow(r); return v ? { ...v, containers: [] } : null; })()
      };
      res.json(body);
    })().catch(next);
  });

  // ---- sessions ----
  const setCookie = (res: Response, value: string, maxAge: number) => res.append('Set-Cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`);
  const endSession = (id: number) => db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND ended_at IS NULL").run(id);
  const endLinkSessions = (linkId: number) => db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE link_id = ? AND ended_at IS NULL").run(linkId);
  const endPersonSessions = (personId: number) => db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE person_id = ? AND ended_at IS NULL").run(personId);
  const baseUrl = (req: Request) => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const startSession = (res: Response, { role, projectId, linkId = null, email = null, personId = null }:
    { role: Role; projectId: number; linkId?: number | null; email?: string | null; personId?: number | null }) => {
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, role, project_id, link_id, email, person_id) VALUES (?, ?, ?, ?, ?, ?)').run(hash(token), role, projectId, linkId, email, personId);
    setCookie(res, token, SESSION_MAX_AGE);
  };
  const loadSession = (req: Request) => {
    const t = readCookie(req, COOKIE);
    return t ? one<SessionRow>(db, `SELECT s.*, l.token AS link_token, l.label AS link_label, l.active, l.expires_at
                             FROM sessions s LEFT JOIN links l ON l.id = s.link_id
                             WHERE s.token_hash = ?`, hash(t)) : undefined;
  };
  // A client session lives only as long as its link: revoked or expired ends it.
  const checkSession = (req: Request, res: Response): { session: SessionRow | null; ended?: LinkStatus | null } => {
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
  const sessionBody = (s: SessionRow): Session => ({
    role: s.role,
    email: s.role === 'admin' ? s.email || null : null,
    link: s.role === 'client' ? { token: s.link_token ?? '', label: s.link_label ?? '', expiresAt: s.expires_at } : null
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
      const anyKey = !token && 'code-only';
      const until = Math.max(limits.lockedUntil(ipKey), limits.lockedUntil(linkKey), limits.lockedUntil(anyKey));
      if (until) {
        const mins = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        throw new HttpError(429, 'too_many_attempts', `Too many wrong codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
      }
      const code = normaliseCode(req.body?.code);
      if (!code) throw new HttpError(400, 'invalid', 'Enter the 6 digits of your code.');

      const old = loadSession(req);
      // endSession is a no-op on an already ended row.
      if (same(code, adminCode())) {
        const project = one<{ id: number }>(db, 'SELECT id FROM projects ORDER BY id LIMIT 1');
        if (!project) throw new HttpError(503, 'no_project', 'There is no project yet.');
        limits.clear(ipKey);
        if (old) endSession(old.id);
        startSession(res, { role: 'admin', projectId: project.id });
        return res.json({ role: 'admin', email: null, link: null });
      }
      // A team member's own code opens the team view as them.
      const member = !token && one<{ project_id: number; email: string }>(db, 'SELECT project_id, email FROM team_members WHERE code = ?', code);
      if (member) {
        limits.clear(ipKey);
        if (old) endSession(old.id);
        startSession(res, { role: 'admin', projectId: member.project_id, email: member.email });
        return res.json({ role: 'admin', email: member.email, link: null });
      }
      // A code alone finds its person (or a link's shared code); with a full /c/<token>
      // link it must belong to that link.
      const person = one<PersonRow>(db, 'SELECT * FROM client_people WHERE code = ?', code);
      const link = token
        ? one<LinkRow>(db, "SELECT * FROM links WHERE token = ? AND role = 'client'", token)
        : person ? one<LinkRow>(db, 'SELECT * FROM links WHERE id = ?', person.link_id) : byCode(code);
      const who = person && link && person.link_id === link.id ? person : null;
      if (!token && !link) {
        limits.fail(ipKey, MAX_IP_FAILS);
        limits.fail(anyKey, MAX_CODE_ONLY_FAILS);
        throw new HttpError(401, 'wrong_code', 'That code didn’t work. Check it, or ask SAS Logistics for your current code.');
      }
      if (!link) {
        limits.fail(ipKey, MAX_IP_FAILS);
        throw new HttpError(404, 'link_inactive', 'This link isn’t recognised. Ask SAS Logistics for your current link.');
      }
      if (!who && !same(code, link.code || '')) {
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
      if (who) db.prepare("UPDATE client_people SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(who.id);
      startSession(res, { role: 'client', projectId: link.project_id, linkId: link.id, email: who?.email ?? null, personId: who?.id ?? null });
      res.json({ role: 'client', link: { token: link.token, label: link.label, expiresAt: link.expires_at } });
    } catch (e) {
      next(e);
    }
  });

  // A client who forgot their code: a person on a client's list gets a new one by email.
  // The old code stops working; places they are already signed in stay signed in. The
  // answer is the same for any address, so the client lists cannot be guessed from here.
  const forgotAt = new Map<string, number>();
  app.post('/api/auth/client/forgot', async (req, res, next) => {
    try {
      if (!mailReady()) throw new HttpError(503, 'mail_off', 'Email is not set up on this server. Ask SAS Logistics for your code.');
      const email = cleanEmail(req.body?.email);
      if (!email) throw new HttpError(400, 'invalid', 'Enter your email address.');
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'invalid', `Check ${email}.`);
      const sendKey = `send:${req.ip}`;
      if (limits.lockedUntil(sendKey)) throw new HttpError(429, 'too_many_attempts', 'Too many codes asked for. Try again in 15 minutes.');
      const last = forgotAt.get(email) ?? 0;
      if (Date.now() - last < SIGNIN_RESEND_MS) {
        const secs = Math.ceil((SIGNIN_RESEND_MS - (Date.now() - last)) / 1000);
        throw new HttpError(429, 'too_soon', `A code was just sent. You can ask for another in ${secs} seconds.`);
      }
      limits.fail(sendKey, MAX_IP_SENDS);
      forgotAt.set(email, Date.now());
      if (forgotAt.size > 1000) for (const [k, t] of forgotAt) if (Date.now() - t > SIGNIN_RESEND_MS) forgotAt.delete(k);
      const p = one<PersonRow>(db, 'SELECT * FROM client_people WHERE email = ?', email);
      const link = p && one<LinkRow>(db, 'SELECT * FROM links WHERE id = ?', p.link_id);
      if (p && link && linkStatus(link) === 'active') {
        const code = newCode(db);
        db.prepare('UPDATE client_people SET code = ? WHERE id = ?').run(code, p.id);
        db.prepare("INSERT INTO activity (project_id, actor, action, detail) VALUES (?, ?, 'Client asked for a new code', ?)").run(link.project_id, email, link.label);
        try {
          await sendMail({ to: [email], ...personCodeEmail({ label: link.label, code: `R-${code}`, expiresAt: link.expires_at ?? '', reason: 'forgot' }, baseUrl(req)), category: 'client-code' });
        } catch (e) {
          if (e instanceof MailError) throw new HttpError(502, 'mail_failed', e.message);
          throw e;
        }
      }
      res.json({ email });
    } catch (e) {
      next(e);
    }
  });

  // A team member without their code (new device, forgot it): a new one is emailed to an
  // address on the team list, and the old one stops working. The answer is the same
  // whether or not the address is on the list, so the list cannot be guessed from here.
  app.post('/api/auth/email/start', async (req, res, next) => {
    try {
      if (!mailReady()) throw new HttpError(503, 'mail_off', 'Email sign-in is not set up on this server. Use the backup code.');
      const email = cleanEmail(req.body?.email);
      if (!email) throw new HttpError(400, 'invalid', 'Enter your work email.');
      if (email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'invalid', `Check ${email}.`);
      const sendKey = `send:${req.ip}`;
      if (limits.lockedUntil(sendKey)) throw new HttpError(429, 'too_many_attempts', 'Too many codes asked for. Try again in 15 minutes.');
      const last = teamSentAt.get(email) ?? 0;
      if (Date.now() - last < SIGNIN_RESEND_MS) {
        const secs = Math.ceil((SIGNIN_RESEND_MS - (Date.now() - last)) / 1000);
        throw new HttpError(429, 'too_soon', `A code was just sent. You can ask for another in ${secs} seconds.`);
      }
      limits.fail(sendKey, MAX_IP_SENDS);
      // A stranger's address waits too, so the resend wait gives nothing away.
      teamSentAt.set(email, Date.now());
      if (teamSentAt.size > 1000) for (const [k, t] of teamSentAt) if (Date.now() - t > SIGNIN_RESEND_MS) teamSentAt.delete(k);
      const member = onTeam(email);
      if (member) {
        const code = newCode(db);
        db.prepare('UPDATE team_members SET code = ? WHERE email = ?').run(code, email);
        try {
          await sendMail({ to: [email], ...teamCodeEmail(`R-${code}`, baseUrl(req)), category: 'sign-in' });
        } catch (e) {
          if (e instanceof MailError) throw new HttpError(502, 'mail_failed', e.message);
          throw e;
        }
      }
      res.json({ email });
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
      return next(ended && ended !== 'active'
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
  const streams = new Set<Stream>();
  // A stream can end between a broadcast being planned and written (a revoke, a closed
  // tab); writing to it then would throw and take the process down, so skip it.
  const send = (st: Stream, event: string, data: object) => {
    if (st.res.writableEnded || st.res.destroyed) return;
    st.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const inProject = (projectId: number) => [...streams].filter((st) => st.projectId === projectId);
  const notify = (projectId: number) => { for (const st of inProject(projectId)) send(st, 'change', {}); };
  // One identity (the team, or one client link) is online while any of its pages is in
  // use, away while every page it has open is hidden or idle, offline with none open.
  const stateOf = (list: Stream[]): PresenceState => (!list.length ? 'offline' : list.some((st) => !st.away) ? 'online' : 'away');
  const pushPresence = (projectId: number) => {
    const everyone = inProject(projectId);
    const team = stateOf(everyone.filter((st) => st.role === 'admin'));
    const teamSeen = team === 'offline' ? one<{ team_seen_at: string | null }>(db, 'SELECT team_seen_at FROM projects WHERE id = ?', projectId)?.team_seen_at ?? null : null;
    const clients: Record<string, PresenceState> = {};
    for (const id of new Set(everyone.filter((st) => st.role === 'client').map((st) => st.linkId))) {
      clients[String(id)] = stateOf(everyone.filter((st) => st.linkId === id));
    }
    for (const st of everyone) send(st, 'presence', st.role === 'admin' ? { team, teamSeen, clients } satisfies PresencePayload : { team, teamSeen } satisfies PresencePayload);
  };
  // The moment the last page of an identity closes is its exact "Last active".
  const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const recordLeft = (st: Stream) => {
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
  const drop = (st: Stream) => {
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
  const closeLinkStreams = (linkId: number) => {
    for (const st of [...streams]) if (st.linkId === linkId) drop(st);
  };

  // ---- notices (the bell) ----
  // Three things reach everyone, the team and every client: a shipment added, one due
  // (its finish date) within 3 days, and one reaching the last stage. Each is saved, so
  // a page opened later still lists it, and pushed at once on the stream as a
  // "notification" event. Every client sees every shipment, so a notice carries no
  // private detail. A notice is sent only after its write commits (see flushNotices).
  const DUE_DAYS = 3;
  // Days are counted in Dar es Salaam, UTC+3 all year.
  const LOCAL_OFFSET_MS = 3 * 60 * 60 * 1000;
  const today = () => new Date(Date.now() + LOCAL_OFFSET_MS).toISOString().slice(0, 10);
  const plusDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const shortDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const LAST_STAGE = STAGES[STAGES.length - 1];
  const stageAt = (s: string) => `stage ${STAGES.indexOf(s) + 1} of ${STAGES.length}, ${s}`;
  const reader = (req: Request) => (req.role === 'admin' ? `team:${req.actor}` : `link:${req.linkId}`);
  const NOTICE_SQL = `SELECT n.*, i.no, i.title, i.site, i.stage, i.location FROM notifications n JOIN items i ON i.id = n.item_id
                      WHERE i.deleted_at IS NULL`;
  const noticeOf = (n: NotificationRow, read: boolean): Notice =>
    ({ id: n.id, kind: n.kind, no: n.no, title: n.title, site: n.site, text: n.text, at: n.created_at, read });
  // Notices written in the open transaction, sent once it commits.
  let unsent: number[] = [];
  const addNotice = (projectId: number, itemId: number, kind: NoticeKind, text: string, dedupe: string | null = null,
    extra: { actor?: string | null; state?: string | null } = {}) => {
    const r = db.prepare('INSERT OR IGNORE INTO notifications (project_id, item_id, kind, text, dedupe, actor, state) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, itemId, kind, text, dedupe, extra.actor ?? null, extra.state ?? null);
    if (r.changes) unsent.push(Number(r.lastInsertRowid));
  };
  const flushNotices = () => {
    const ids = unsent;
    unsent = [];
    for (const id of ids) {
      const n = one<NotificationRow>(db, `${NOTICE_SQL} AND n.id = ?`, id);
      if (!n) continue;
      for (const st of inProject(n.project_id)) send(st, 'notification', noticeOf(n, false));
      queueMail(n);
    }
  };

  // ---- notice emails ----
  // By the kind of person: clients hear when a shipment is added; both hear it move to a
  // new stage and finish; the team hears when a finish date is close. Both hear every other change to a shipment
  // and its documents, free days running out, and the demurrage and storage building up;
  // a team member is not emailed the changes they made themselves.
  // Each person's emails can be turned off. Notices wait noticeMailMs and then go out
  // together, one email per person, so a spreadsheet upload sends one summary, not dozens.
  type Audience = 'client' | 'team';
  const MAIL_TO: Record<NoticeKind, Audience[]> = {
    created: ['client'], stage: ['client', 'team'], finalized: ['client', 'team'], due_soon: ['team'],
    free_days: ['client', 'team'], change: ['client', 'team'], charges: ['client', 'team']
  };
  const mailBase = () => (process.env.BASE_URL || 'https://sas.raioperations.com').replace(/\/$/, '');
  const mailQueue = new Map<string, { team: boolean; ids: Set<number> }>();
  let mailTimer: ReturnType<typeof setTimeout> | null = null;
  const recipientsFor = (projectId: number, who: 'client' | 'team') => (who === 'client'
    ? all<{ email: string }>(db, `SELECT p.email FROM client_people p JOIN links l ON l.id = p.link_id
                                  WHERE l.project_id = ? AND l.role = 'client' AND l.active = 1 AND p.notify = 1
                                    AND (l.expires_at IS NULL OR l.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))`, projectId)
    : all<{ email: string }>(db, 'SELECT email FROM team_members WHERE project_id = ? AND notify = 1', projectId));
  const queueMail = (n: NotificationRow) => {
    if (!mailReady()) return;
    for (const who of MAIL_TO[n.kind]) {
      for (const { email } of recipientsFor(n.project_id, who)) {
        if (who === 'team' && n.actor && email.toLowerCase() === n.actor.toLowerCase()) continue;
        const q = mailQueue.get(email) ?? { team: who === 'team', ids: new Set<number>() };
        q.ids.add(n.id);
        mailQueue.set(email, q);
      }
    }
    if (mailQueue.size && !mailTimer) {
      mailTimer = setTimeout(() => { void sendQueuedMail(); }, noticeMailMs);
      mailTimer.unref();
    }
  };
  // Whether a notice can still be rewritten before anyone reads it by email: it is waiting in
  // the queue, or it is new and nobody was due an email for it.
  const mailed = new Set<number>();
  const mailWaiting = (n: NotificationRow) => [...mailQueue.values()].some((q) => q.ids.has(n.id))
    || (!mailed.has(n.id) && Date.now() - Date.parse(n.created_at) < noticeMailMs);
  // An email's notices, one section per shipment in the order they happened. Each section
  // opens with where the cargo is now, so a notice's own "is currently in stage" sentence
  // is left out of its lines; a stage move then needs no line of its own.
  const byShipment = (notices: NotificationRow[]): NoticeShipment[] => {
    const out = new Map<number, NoticeShipment>();
    for (const n of notices) {
      const s = out.get(n.no) ?? { title: n.title, site: n.site, where: whereNow(n.title, STAGES, n.stage!, n.location), lines: [] };
      out.set(n.no, s);
      const at = n.text.indexOf(`${n.title} is currently in stage`);
      const rest = (at < 0 ? n.text : n.text.slice(0, at)).trim();
      for (const l of rest.split('\n')) if (l.trim()) s.lines.push(l.trim());
    }
    return [...out.values()];
  };
  const sendQueuedMail = async () => {
    if (mailTimer) clearTimeout(mailTimer);
    mailTimer = null;
    const batch = [...mailQueue];
    mailQueue.clear();
    for (const [, q] of batch) for (const id of q.ids) mailed.add(id);
    for (const [email, q] of batch) {
      const notices = [...q.ids].map((id) => one<NotificationRow>(db, `${NOTICE_SQL} AND n.id = ?`, id)).filter((n): n is NotificationRow => !!n);
      if (!notices.length) continue;
      try {
        await sendMail({ to: [email], ...noticesEmail(byShipment(notices), mailBase(), q.team), category: 'shipment-updates' });
      } catch (e) {
        console.error('Could not email shipment updates to', email, e instanceof Error ? e.message : e);
      }
    }
  };
  // Tests send the queue at once instead of waiting.
  app.locals.sendQueuedMail = sendQueuedMail;
  // Shipments due within DUE_DAYS that have not had a notice for that finish date. Runs
  // after every write and every 10 minutes, so a date that comes into range on its own
  // is caught too. A shipment already at the last stage is done, not due.
  const sweepDue = (projectId: number | null = null) => {
    const from = today();
    const due = all<ItemRow>(db, `SELECT * FROM items WHERE deleted_at IS NULL AND stage != ?
                                  AND finish_date BETWEEN ? AND ? ${projectId === null ? '' : 'AND project_id = ?'}`,
    LAST_STAGE, from, plusDays(from, DUE_DAYS), ...(projectId === null ? [] : [projectId]));
    for (const it of due) {
      const days = Math.round((Date.parse(`${it.finish_date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
      const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
      addNotice(it.project_id, it.id, 'due_soon', `Due ${when}, on ${shortDay(it.finish_date!)}. At ${stageAt(it.stage)}.`,
        `due:${it.id}:${it.finish_date}`);
    }
    sweepFreeDays(projectId);
  };
  // Free days at the stage a shipment is at: a notice when the last free day is today or
  // tomorrow, and one when they have run out (demurrage and storage then add up daily).
  const sweepFreeDays = (projectId: number | null) => {
    const now = today();
    type Row = ItemRow & { entered_on: string; free_days: number };
    const rows = all<Row>(db, `SELECT i.*, s.entered_on, s.free_days FROM items i JOIN item_stages s ON s.item_id = i.id AND s.stage = i.stage
                               WHERE i.deleted_at IS NULL AND s.entered_on IS NOT NULL AND s.free_days IS NOT NULL
                               ${projectId === null ? '' : 'AND i.project_id = ?'}`, ...(projectId === null ? [] : [projectId]));
    for (const it of rows) {
      const [c] = stageClocks([{ stage: it.stage, enteredOn: it.entered_on, freeDays: it.free_days }], now);
      if (c.left === null || c.left > 1) continue;
      const lastFree = plusDays(it.entered_on, it.free_days - 1);
      const key = `free:${it.id}:${it.stage}:${it.entered_on}:${it.free_days}`;
      const rates = dailyRates(it);
      if (c.left < 0) {
        addNotice(it.project_id, it.id, 'free_days', `Free days at ${it.stage} ran out on ${shortDay(lastFree)}. ${rates} now add up each day.`, `${key}:over`);
      } else {
        addNotice(it.project_id, it.id, 'free_days', `Free days at ${it.stage} end ${c.left === 0 ? 'today' : 'tomorrow'}, ${shortDay(lastFree)}. ${rates} start the day after.`, `${key}:ending`);
      }
    }
    sweepCharges(projectId);
  };
  // "Demurrage USD 90 a day and storage TZS 40,000 a day", or without amounts when no rate is set.
  const perDay = (amount: number | null, currency: string | null) => (amount === null || !currency ? null : `${currency} ${amount.toLocaleString('en-US')} a day`);
  const dailyRates = (it: Pick<ItemRow, 'demurrage_rate' | 'demurrage_currency' | 'storage_rate' | 'storage_currency'>) => {
    const d = perDay(it.demurrage_rate, it.demurrage_currency);
    const s = perDay(it.storage_rate, it.storage_currency);
    return d || s ? `Demurrage${d ? ` ${d}` : ''} and storage${s ? ` ${s}` : ''}` : 'Demurrage and storage';
  };
  // Once a day, from 07:00 in Dar es Salaam, the running demurrage and storage of every
  // shipment whose current stage is past its free days. A shipment at the last stage has
  // left the port, so nothing more builds up.
  const sweepCharges = (projectId: number | null) => {
    if (new Date(Date.now() + LOCAL_OFFSET_MS).getUTCHours() < chargesHour) return;
    const now = today();
    const items = all<ItemRow>(db, `SELECT * FROM items WHERE deleted_at IS NULL AND stage != ? ${projectId === null ? '' : 'AND project_id = ?'}`,
      LAST_STAGE, ...(projectId === null ? [] : [projectId]));
    for (const it of items) {
      const stageLog = logOf(it);
      const f = fees({ stageLog, demurrageRate: rateOf(it.demurrage_rate, it.demurrage_currency), storageRate: rateOf(it.storage_rate, it.storage_currency) }, now);
      const current = f.clocks.at(-1);
      if (!current || current.daysOver <= 0) continue;
      const money = (r: Rate | null) => (r ? `${r.currency} ${r.amount.toLocaleString('en-US')}` : null);
      const d = money(f.demurrage);
      const s = money(f.storage);
      const so = d || s ? ` Demurrage${d ? ` ${d}` : ' (no rate set)'} and storage${s ? ` ${s}` : ' (no rate set)'} so far.` : ' No daily rate is set for demurrage or storage.';
      addNotice(it.project_id, it.id, 'charges',
        `${plural(current.daysOver, 'day')} over the free days at ${it.stage}.${so}`, `charges:${it.id}:${now}`);
    }
  };
  // Exchange rates every two days; open pages reload to pick them up.
  startFx(db, fxKey, fxFetch, () => {
    for (const { id } of all<{ id: number }>(db, 'SELECT id FROM projects')) notify(id);
  });
  const dueTimer = setInterval(() => {
    try {
      tx(db, () => sweepDue());
      flushNotices();
    } catch (e) {
      unsent = [];
      console.error('Could not check for shipments coming due', e);
    }
  }, 10 * 60 * 1000);
  dueTimer.unref();
  // Started now too, for anything that came into range while the server was down.
  queueMicrotask(() => { try { tx(db, () => sweepDue()); flushNotices(); } catch { unsent = []; } });
  api.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 5000\n\n');
    const sid = typeof req.query.sid === 'string' ? req.query.sid.slice(0, 64) : null;
    const st: Stream = { res, sid, sessionId: req.sessionId, projectId: req.projectId, role: req.role, linkId: req.linkId, beat: Date.now(), away: req.query.away === '1' };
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

  const only = (role: Role): RequestHandler => (req, res, next) => (req.role === role ? next() : next(new HttpError(403, 'forbidden')));

  const findItem = (req: Request) => {
    const no = Number(req.params.no);
    const it = Number.isInteger(no) ? one<ItemRow>(db, 'SELECT * FROM items WHERE project_id = ? AND no = ? AND deleted_at IS NULL', req.projectId, no) : undefined;
    if (!it) throw new HttpError(404, 'not_found', 'Shipment not found');
    return it;
  };
  const touch = (id: number, fields: Record<string, SQLInputValue>) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')},
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  };
  const markItemUpdated = (id: number) => db.prepare("UPDATE items SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(id);
  const respond = (req: Request, res: Response) => res.json(snapshot(db, req.projectId, req.role, req.linkId));
  // The activity log: every team change, against the person who made it.
  const log = (req: Request, action: string, detail = '', itemId: number | null = null) => db
    .prepare('INSERT INTO activity (project_id, item_id, actor, action, detail) VALUES (?, ?, ?, ?, ?)')
    .run(req.projectId, itemId, req.actor || 'unknown', action, detail);
  // A write: runs in one transaction, tells every open page, answers with the new snapshot.
  // A write may also bring a shipment into the "due" window; its notices go out after the commit.
  const handle = (fn: (req: Request, res: Response) => void): RequestHandler => (req, res, next) => {
    try {
      tx(db, () => {
        fn(req, res);
        sweepDue(req.projectId);
      });
      flushNotices();
      notify(req.projectId);
      respond(req, res);
    } catch (e) {
      unsent = [];
      next(e);
    }
  };
  // A team message goes to every client ('all': one row, no thread), or to the clients
  // named (one row in each client's own thread, so each sees only their copy).
  const recipients = (req: Request): (number | null)[] => {
    const to: unknown = req.body.to;
    if (to === 'all') return [null];
    const ids = [...new Set((Array.isArray(to) ? to : [to]).map(Number))];
    const known = db.prepare("SELECT 1 FROM links WHERE id = ? AND project_id = ? AND role = 'client'");
    if (!ids.length || ids.length > MAX_RECIPIENTS || ids.some((id) => !Number.isInteger(id) || !known.get(id, req.projectId))) {
      throw new HttpError(400, 'invalid', 'Choose who the message is for');
    }
    return ids;
  };
  // Files this viewer uploaded for the message they are about to send.
  const stagedFiles = (req: Request) => {
    const ids: unknown = req.body.files;
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids) || ids.length > MAX_CHAT_FILES) throw new HttpError(400, 'invalid', `Attach up to ${MAX_CHAT_FILES} files`);
    const get = db.prepare('SELECT id FROM message_files WHERE id = ? AND project_id = ? AND staged_by = ?');
    return [...new Set(ids.map(Number))].map((id) => {
      const f = Number.isInteger(id) ? get.get(id, req.projectId, viewerOf(req.role, req.linkId)) as { id: number } | undefined : undefined;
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
      const last = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM events WHERE item_id = ?', it.id);
      const lastFeedback = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM feedback WHERE item_id = ?', it.id);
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
    const raw: unknown = req.body?.thread;
    let thread: string;
    let latest: number;
    if (raw === 'all') {
      thread = 'all';
      latest = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND link_id IS NULL', req.projectId);
    } else {
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'invalid', 'Name a conversation');
      if (!db.prepare("SELECT 1 FROM links WHERE id = ? AND project_id = ? AND role = 'client'").get(id, req.projectId)) {
        throw new HttpError(404, 'not_found', 'Conversation not found');
      }
      thread = String(id);
      latest = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND (link_id = ? OR link_id IS NULL)', req.projectId, id);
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
        const everyone = to.includes(null);
        for (const st of inProject(req.projectId)) {
          if (st.role === 'client' && (everyone || to.includes(st.linkId))) send(st, 'typing', { stop });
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
      const last = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ?', req.projectId);
      const save = db.prepare(`INSERT INTO message_reads (project_id, viewer, last_message_id) VALUES (?, ?, ?)
                  ON CONFLICT (project_id, viewer) DO UPDATE SET last_message_id = MAX(last_message_id, excluded.last_message_id)`);
      if (req.role === 'client') save.run(req.projectId, viewerOf('client', req.linkId), last);
      else {
        const threads = ([] as unknown[]).concat(req.body?.thread ?? []).map(Number);
        if (!threads.length || threads.length > MAX_RECIPIENTS || threads.some((t) => !Number.isInteger(t))) throw new HttpError(400, 'invalid', 'Name the conversation');
        for (const t of threads) save.run(req.projectId, `admin@${t}`, last);
      }
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // The bell: the last 100 notices, newest first, with this viewer's read state. Read
  // state is per person (each team member and each client link), not shared.
  const noticesFor = (req: Request): Notices => {
    const who = reader(req);
    const through = one<{ through_id: number }>(db, 'SELECT through_id FROM notification_marks WHERE viewer = ?', who)?.through_id ?? 0;
    const opened = new Set(all<{ notification_id: number }>(db, 'SELECT notification_id FROM notification_reads WHERE viewer = ?', who)
      .map((r) => r.notification_id));
    const items = all<NotificationRow>(db, `${NOTICE_SQL} AND n.project_id = ? ORDER BY n.id DESC LIMIT 100`, req.projectId)
      .map((n) => noticeOf(n, n.id <= through || opened.has(n.id)));
    return { items, unread: items.filter((n) => !n.read).length, through };
  };
  api.get('/notifications', (req, res) => res.json(noticesFor(req)));
  // { id } reads one notice; no id reads everything there is now.
  api.post('/notifications/read', (req, res, next) => {
    try {
      const who = reader(req);
      const id = req.body?.id;
      if (id === undefined || id === null) {
        const last = num(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM notifications WHERE project_id = ?', req.projectId);
        tx(db, () => {
          db.prepare(`INSERT INTO notification_marks (viewer, through_id) VALUES (?, ?)
                      ON CONFLICT (viewer) DO UPDATE SET through_id = MAX(through_id, excluded.through_id)`).run(who, last);
          // Single reads at or below the mark say nothing more.
          db.prepare('DELETE FROM notification_reads WHERE viewer = ? AND notification_id <= ?').run(who, last);
        });
      } else {
        const n = Number(id);
        if (!Number.isSafeInteger(n) || !db.prepare('SELECT 1 FROM notifications WHERE id = ? AND project_id = ?').get(n, req.projectId)) {
          throw new HttpError(404, 'not_found', 'Notice not found');
        }
        db.prepare('INSERT OR IGNORE INTO notification_reads (viewer, notification_id) VALUES (?, ?)').run(who, n);
      }
      res.json(noticesFor(req));
    } catch (e) {
      next(e);
    }
  });

  // ---- shipments (SAS team) ----
  // A shipment is an item: site = shipping line, title = consignment number (typed by
  // SAS, unique among live shipments), info = status update for the client.
  // No stage is skipped: a new shipment starts at stage 1, and an edit moves it at most
  // one stage forward. Going back (to correct a mistake) is allowed. A spreadsheet upload
  // may put a shipment at any stage (anyStage), since it brings in work already under way.
  type ShipmentCols = Pick<ItemRow, 'site' | 'title' | 'info' | 'stage' | 'pct' | 'start_date' | 'finish_date' | 'eta' | 'charges'
    | 'exit_plate' | 'exit_container' | 'exit_tag' | 'location' | 'bl_number' | 'demurrage_rate' | 'demurrage_currency' | 'storage_rate' | 'storage_currency'>;
  interface Shipment { cols: ShipmentCols; log: StageEntry[] }
  interface ShipmentOpts {
    exceptId?: number;
    prevStage?: string | null;
    prevLog?: StageEntry[];
    anyStage?: boolean;
    // Shipping lines a spreadsheet adds, accepted before they are on the list.
    newLines?: string[];
  }
  // The stages reached, each with its entry day and free days. What the save gives wins;
  // otherwise what was saved before stays. The stage the shipment moves to in this save
  // began today unless another day is given.
  const stageLogOf = (v: unknown, st: string, prevStage: string | null, prevLog: StageEntry[]): StageEntry[] => {
    if (v !== undefined && v !== null && !Array.isArray(v)) throw new HttpError(400, 'invalid', 'Stage days must be a list');
    const given = new Map<string, Record<string, unknown>>();
    for (const e of (v as Record<string, unknown>[] | undefined) || []) if (e && typeof e.stage === 'string') given.set(e.stage, e);
    const kept = new Map(prevLog.map((e) => [e.stage, e]));
    const reached = prevStage == null ? -1 : STAGES.indexOf(prevStage);
    const to = STAGES.indexOf(st);
    const now = darToday();
    return STAGES.slice(0, to + 1).map((s, i) => {
      const g = given.get(s);
      const old = i > reached ? undefined : kept.get(s);
      let enteredOn = g && 'enteredOn' in g ? day(g.enteredOn, `The day it entered ${s}`) : old?.enteredOn ?? null;
      if (!enteredOn && i === to && i > reached) enteredOn = now;
      if (enteredOn && enteredOn > now) throw new HttpError(400, 'invalid', `${s} cannot start after today`);
      const freeDays = g && 'freeDays' in g ? freeDaysOf(g.freeDays, s) : old?.freeDays ?? null;
      return { stage: s, enteredOn, freeDays };
    });
  };
  const shipment = (b: Record<string, unknown>, projectId: number, o: ShipmentOpts = {}): Shipment => {
    const { exceptId = 0, prevStage = null, prevLog = [], anyStage = false, newLines = [] } = o;
    const consignment = text(b.title, 'Consignment number', { max: 60 });
    const clash = db.prepare(`SELECT no FROM items WHERE project_id = ? AND deleted_at IS NULL AND id != ?
                              AND lower(title) = lower(?)`).get(projectId, exceptId, consignment);
    if (clash) throw new HttpError(409, 'duplicate', `Consignment ${consignment} is already on the tracker`);
    const st = stage(b.stage ?? STAGES[0]);
    const from = prevStage == null ? -1 : Math.max(0, STAGES.indexOf(prevStage));
    if (!anyStage && STAGES.indexOf(st) > from + 1) {
      throw new HttpError(400, 'stage_skipped', prevStage == null
        ? `A new shipment starts at stage 1, ${STAGES[0]}`
        : `Finish stage ${from + 1}, ${STAGES[from]}, first: the next stage is ${STAGES[from + 1]}`);
    }
    const start = day(b.startDate, 'Start date');
    const finish = day(b.finishDate, 'Finish date');
    if (start && finish && finish < start) throw new HttpError(400, 'invalid', 'The finish date is before the start date');
    // No order between ETA and start: SAS often takes a shipment on after it has arrived.
    const eta = day(b.eta, 'ETA');
    const siteIn = text(b.site, 'Shipping line', { max: 120 });
    const site = newLines.find((n) => n.toLowerCase() === siteIn.toLowerCase()) ?? lineName(projectId, siteIn);
    const dem = rate(b.demurrageRate, 'demurrage');
    const sto = rate(b.storageRate, 'storage');
    return {
      cols: {
        site, title: consignment,
        info: text(b.info, 'Status', { required: false }), stage: st, pct: stagePct(st),
        start_date: start, finish_date: finish, eta, charges: JSON.stringify(charges(b.charges)),
        // Kept when the stage moves back, so nothing typed is lost; shown at Port Exit.
        exit_plate: plate(b.exitPlate), exit_container: container(b.exitContainer),
        exit_tag: text(b.exitTag, 'Container tag', { required: false, max: 40 }) || null,
        location: text(b.location, 'Cargo location', { required: false, max: 120 }) || null,
        bl_number: blNo(b.blNumber),
        demurrage_rate: dem?.amount ?? null, demurrage_currency: dem?.currency ?? null,
        storage_rate: sto?.amount ?? null, storage_currency: sto?.currency ?? null
      },
      log: stageLogOf(b.stageLog, st, prevStage, prevLog)
    };
  };
  const logOf = (it: ItemRow) => stageLogFor(it, all<StageRow>(db, 'SELECT * FROM item_stages WHERE item_id = ?', it.id));
  const saveLog = (itemId: number, log: StageEntry[]) => {
    db.prepare('DELETE FROM item_stages WHERE item_id = ?').run(itemId);
    const ins = db.prepare('INSERT INTO item_stages (item_id, stage, entered_on, free_days) VALUES (?, ?, ?, ?)');
    for (const e of log) ins.run(itemId, e.stage, e.enteredOn, e.freeDays);
  };
  // A saved shipment as a body the routes accept, for a spreadsheet row to update.
  const bodyOf = (it: ItemRow, log: StageEntry[]): Record<string, unknown> => ({
    site: it.site, title: it.title, info: it.info, stage: it.stage, startDate: it.start_date, finishDate: it.finish_date, eta: it.eta,
    charges: chargeList(it.charges), exitPlate: it.exit_plate, exitContainer: it.exit_container, exitTag: it.exit_tag, location: it.location, blNumber: it.bl_number, stageLog: log,
    demurrageRate: rateOf(it.demurrage_rate, it.demurrage_currency), storageRate: rateOf(it.storage_rate, it.storage_currency)
  });

  // What the history shows of a shipment: its fields, plus the free days and the two rates
  // as text. Entry days are left out: they move on every stage change.
  type View = Record<string, string | number | null>;
  const rateText = (amount: number | null, currency: string | null) => (amount === null || !currency ? '' : `${currency} ${amount.toLocaleString('en-US')} a day`);
  const viewOf = (c: ShipmentCols, log: StageEntry[]): View => ({
    title: c.title, site: c.site, stage: c.stage, info: c.info, start_date: c.start_date, finish_date: c.finish_date, eta: c.eta, charges: c.charges,
    exit_plate: c.exit_plate, exit_container: c.exit_container, exit_tag: c.exit_tag, location: c.location, bl_number: c.bl_number,
    free_days: log.filter((e) => e.freeDays !== null).map((e) => `${e.stage} ${e.freeDays}`).join(', '),
    demurrage: rateText(c.demurrage_rate, c.demurrage_currency), storage: rateText(c.storage_rate, c.storage_currency)
  });
  // One line per changed field, "Field: before → after", for the activity log.
  const FIELD_LABELS: [string, string][] = [['title', 'Consignment'], ['site', 'Shipping line'], ['stage', 'Stage'], ['location', 'Cargo location'], ['info', 'Status'],
    ['bl_number', 'B/L number'], ['start_date', 'Start date'], ['finish_date', 'Finish date'], ['eta', 'ETA'], ['charges', 'Charges'],
    ['exit_plate', 'Plate number'], ['exit_container', 'Container number'], ['exit_tag', 'Container tag'],
    ['free_days', 'Free days'], ['demurrage', 'Cost of Demurrage Per Day'], ['storage', 'Cost of Storage Per Day']];
  const clip = (v: unknown) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? (s.length > 80 ? `${s.slice(0, 79)}…` : s) : '—'; };
  const chargeText = (json: string | number | null | undefined) => {
    const list = chargeList(typeof json === 'string' ? json : null);
    return list.length ? list.map((c) => `${c.name}${c.kind === 'line' ? ' (line)' : ''} ${c.currency} ${Number(c.amount).toLocaleString('en-US')}`).join(', ') : '—';
  };
  // Charges are compared as they read, so one saved before charge kinds existed is unchanged.
  const shown = (v: View, k: string) => (k === 'charges' ? chargeText(v.charges) : String(v[k] ?? ''));
  // Stage and cargo location have notices of their own, so a change notice leaves them out.
  const OWN_NOTICE = new Set(['stage', 'location']);
  // Free days and charges are lists, so they change one entry at a time: "Free days at
  // Receiving: 5 → 7", "Taxes and duties: USD 24,400 → USD 25,000". A notice shows values
  // in full; the history clips long ones.
  const freeDaysMap = (v: string | number | null | undefined) => new Map(String(v ?? '').split(', ').filter(Boolean)
    .map((e) => /^(.*) (\d+)$/.exec(e)).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2]] as [string, string]));
  const chargeMap = (json: string | number | null | undefined) => new Map(chargeList(typeof json === 'string' ? json : null)
    .map((c) => [`${c.name}${c.kind === 'line' ? ' (line)' : ''}`, `${c.currency} ${Number(c.amount).toLocaleString('en-US')}`] as [string, string]));
  const entryChanges = (label: (name: string) => string, before: Map<string, string>, after: Map<string, string>, cut: (v: unknown) => string) => {
    const out: string[] = [];
    for (const [name, was] of before) {
      const now = after.get(name);
      if (now === undefined) out.push(`${label(name)}: ${cut(was)} → —`);
      else if (now !== was) out.push(`${label(name)}: ${cut(was)} → ${cut(now)}`);
    }
    for (const [name, now] of after) if (!before.has(name)) out.push(`${label(name)}: — → ${cut(now)}`);
    return out;
  };
  const shipmentChanges = (before: View, after: View, forNotice = false) => {
    const cut = forNotice ? (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim() || '—' : clip;
    return FIELD_LABELS
      .filter(([k]) => !(forNotice && OWN_NOTICE.has(k)) && shown(before, k) !== shown(after, k))
      .flatMap(([k, label]) => (k === 'charges'
        ? entryChanges((n) => n, chargeMap(before.charges), chargeMap(after.charges), cut)
        : k === 'free_days'
          ? entryChanges((n) => `Free days at ${n}`, freeDaysMap(before.free_days), freeDaysMap(after.free_days), cut)
          : [`${label}: ${cut(before[k])} → ${cut(after[k])}`]));
  };

  // ---- shipping lines (SAS team) ----
  // A shipment's line must be on the list; it is stored with the list's spelling.
  const lineName = (projectId: number, v: unknown) => {
    const name = text(v, 'Shipping line', { max: 120 });
    const hit = projectLines(db, projectId).find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new HttpError(400, 'invalid', `${name} is not on the shipping line list. Add it first.`);
    return hit.name;
  };
  const lineClash = (projectId: number, name: string, exceptId = 0) => {
    if (projectLines(db, projectId).some((l) => l.id !== exceptId && l.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'duplicate', `${name} is already on the list`);
    }
  };
  const findLine = (req: Request): LineRow => {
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
    const n = num(db, 'SELECT COUNT(*) AS n FROM items WHERE project_id = ? AND deleted_at IS NULL AND site = ?', req.projectId, line.name);
    if (n) throw new HttpError(409, 'in_use', `${line.name} still has ${n === 1 ? '1 shipment' : `${n} shipments`}. Move or delete them first.`);
    db.prepare('DELETE FROM shipping_lines WHERE id = ?').run(line.id);
    log(req, 'Removed shipping line', line.name);
  }));

  // Adds a shipment and its first stage, with its notice. Returns its id.
  const addShipment = (req: Request, s: Shipment) => {
    const next = num(db, 'SELECT COALESCE(MAX(no), 0) + 1 AS n FROM items WHERE project_id = ?', req.projectId);
    const now = new Date().toISOString();
    const c = s.cols;
    const { lastInsertRowid } = db.prepare(`INSERT INTO items (project_id, no, site, title, info, stage, pct, start_date, finish_date, eta, charges,
                exit_plate, exit_container, exit_tag, location, bl_number, demurrage_rate, demurrage_currency, storage_rate, storage_currency, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.projectId, next, c.site, c.title, c.info, c.stage, c.pct, c.start_date, c.finish_date, c.eta, c.charges,
      c.exit_plate, c.exit_container, c.exit_tag, c.location, c.bl_number, c.demurrage_rate, c.demurrage_currency, c.storage_rate, c.storage_currency, now, now
    );
    const id = Number(lastInsertRowid);
    saveLog(id, s.log);
    log(req, 'Added shipment', `${c.title} on ${c.site}, at ${c.stage}`, id);
    addNotice(req.projectId, id, 'created', `New shipment on ${c.site}. ${whereNow(c.title, STAGES, c.stage, c.location)}`, `created:${id}`);
    return id;
  };

  // A change to a shipment or its documents, for RAI and the team. Like the history, saves
  // by the same person fold into one notice while it waits to be emailed, so typing in the
  // editor sends one email; undoing everything takes the notice away again.
  // A history line as a notice reads it: a field filled in is "Field: value", one emptied
  // "Field: value → removed", never the dash the history keeps for nothing.
  const plainLine = (l: string) => l.replace(/^([^:]+): — → /, '$1: ').replace(/ → —$/, ' → removed');
  interface ChangeState { before: View | null; lines: string[]; files: string[] }
  const noteChange = (req: Request, itemId: number, o: { before?: View; after?: View; files?: string[] }) => {
    const actor = req.actor || 'unknown';
    const last = one<NotificationRow>(db, "SELECT * FROM notifications WHERE item_id = ? AND kind = 'change' ORDER BY id DESC LIMIT 1", itemId);
    const open = last && last.state && last.actor === actor && mailWaiting(last) ? last : null;
    const st: ChangeState = open ? JSON.parse(open.state!) : { before: null, lines: [], files: [] };
    if (o.before && o.after) {
      st.before ??= o.before;
      st.lines = shipmentChanges(st.before, o.after, true);
    }
    if (o.files) st.files.push(...o.files);
    const text = [...st.lines.map(plainLine), ...st.files].join('\n');
    if (open && text) {
      db.prepare('UPDATE notifications SET text = ?, state = ? WHERE id = ?').run(text, JSON.stringify(st), open.id);
    } else if (open) {
      db.prepare('DELETE FROM notification_reads WHERE notification_id = ?').run(open.id);
      db.prepare('DELETE FROM notifications WHERE id = ?').run(open.id);
    } else if (text) {
      addNotice(req.projectId, itemId, 'change', text, null, { actor, state: JSON.stringify(st) });
    }
  };

  // Saves a change to a shipment. The log keeps each changed field, before and after; a
  // save that changes nothing logs nothing. The editor saves as people type, so saves by
  // the same person within 5 minutes of their last one fold into that entry: first value →
  // latest value (gone if they undid it all).
  const editShipment = (req: Request, it: ItemRow, s: Shipment) => {
    const prevLog = logOf(it);
    touch(it.id, s.cols);
    saveLog(it.id, s.log);
    const from = STAGES.indexOf(it.stage);
    const to = STAGES.indexOf(s.cols.stage);
    // Reaching the last stage is a notice every time it happens (a reset and a second finish count again).
    const where = whereNow(s.cols.title, STAGES, s.cols.stage, s.cols.location);
    if (s.cols.stage === LAST_STAGE && it.stage !== LAST_STAGE) {
      addNotice(req.projectId, it.id, 'finalized', `Finalised. ${where}`);
    } else if (to > from) {
      addNotice(req.projectId, it.id, 'stage', where, `stage:${it.id}:${s.cols.stage}:${s.log.at(-1)?.enteredOn ?? ''}`);
    } else if ((s.cols.location || '') !== (it.location || '')) {
      // A new place for the cargo. The editor saves as SAS types, so while this shipment's
      // last notice is still waiting to be emailed it is brought up to date instead of
      // adding one per keystroke.
      const last = one<NotificationRow>(db, "SELECT * FROM notifications WHERE item_id = ? AND kind IN ('created', 'stage', 'finalized') ORDER BY id DESC LIMIT 1", it.id);
      if (last && mailWaiting(last)) {
        const text = last.kind === 'created' ? `New shipment on ${s.cols.site}. ${where}` : last.kind === 'finalized' ? `Finalised. ${where}` : where;
        db.prepare('UPDATE notifications SET text = ? WHERE id = ?').run(text, last.id);
      } else if (s.cols.location) {
        addNotice(req.projectId, it.id, 'stage', where);
      }
    }
    const after = viewOf(s.cols, s.log);
    noteChange(req, it.id, { before: viewOf(it, prevLog), after });
    const last = one<ActivityRow>(db, 'SELECT * FROM activity WHERE item_id = ? ORDER BY id DESC LIMIT 1', it.id);
    const fold = last && last.action === 'Edited shipment' && last.actor === (req.actor || 'unknown') && last.before_state
      && Date.now() - Date.parse(last.created_at) < 5 * 60 * 1000;
    if (last && fold) {
      const changes = shipmentChanges(JSON.parse(last.before_state!), after);
      if (changes.length) {
        db.prepare("UPDATE activity SET detail = ?, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(changes.join('\n'), last.id);
      } else {
        db.prepare('DELETE FROM activity WHERE id = ?').run(last.id);
      }
      return;
    }
    const before = viewOf(it, prevLog);
    const changes = shipmentChanges(before, after);
    if (!changes.length) return;
    db.prepare('INSERT INTO activity (project_id, item_id, actor, action, detail, before_state) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.projectId, it.id, req.actor || 'unknown', 'Edited shipment', changes.join('\n'), JSON.stringify(before));
  };

  api.post('/items', only('admin'), handle((req) => {
    addShipment(req, shipment(req.body, req.projectId));
  }));

  api.delete('/items/:no', only('admin'), handle((req) => {
    const it = findItem(req);
    db.prepare("UPDATE items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(it.id);
    log(req, 'Deleted shipment', it.title, it.id);
  }));

  api.post('/items/:no/restore', only('admin'), handle((req) => {
    const no = Number(req.params.no);
    const it = Number.isInteger(no) ? one<{ id: number; deleted_at: string; title: string }>(db,
      'SELECT id, deleted_at, title FROM items WHERE project_id = ? AND no = ? AND deleted_at IS NOT NULL', req.projectId, no) : undefined;
    if (!it || Date.parse(it.deleted_at) + ITEM_UNDO_MS <= Date.now()) {
      throw new HttpError(404, 'not_found', 'Deleted item not found');
    }
    db.prepare("UPDATE items SET deleted_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(it.id);
    log(req, 'Restored shipment', it.title, it.id);
  }));

  // Every field of a shipment can be corrected, the consignment number included.
  api.patch('/items/:no', only('admin'), handle((req) => {
    const it = findItem(req);
    const s = shipment(req.body, req.projectId, { exceptId: it.id, prevStage: it.stage, prevLog: logOf(it) });
    editShipment(req, it, s);
    // Live tracking follows the numbers it started with: new ones need it started again.
    const was = trackBy(it), now = trackBy({ ...it, ...s.cols });
    if ((it.sg_voyage || it.sg_error) && trackNumberOf(was) !== trackNumberOf(now)) {
      db.prepare('UPDATE items SET sg_voyage = NULL, sg_checked_at = NULL, sg_error = NULL WHERE id = ?').run(it.id);
      log(req, 'Cleared live tracking', `${s.cols.title}: the container or B/L number changed`, it.id);
    }
  }));

  // Live tracking (server/ship24.ts): looks the container (or B/L) number up with the carrier
  // through Ship24, now, and keeps the answer. Each press is one call from the Ship24 per-call
  // plan, so it is logged; a failed lookup keeps the results already there.
  api.post('/items/:no/live', only('admin'), (req, res, next) => {
    void (async () => {
      const it = findItem(req);
      if (!ship24Key) throw new HttpError(503, 'not_configured', 'Live tracking is not set up on this server yet (SHIP24_API_KEY).');
      const by = trackBy(it);
      const number = trackNumberOf(by);
      if (!number) throw new HttpError(400, 'invalid', 'Add the B/L number or a container number first, then look it up');
      let v: Voyage;
      try {
        v = await lookupShip24(ship24Key, { number, courier: courierOf(it.site), line: it.site }, ship24Fetch);
      } catch (e) {
        if (!(e instanceof Ship24Error)) throw e;
        db.prepare('UPDATE items SET sg_error = ? WHERE id = ?').run(e.message, it.id);
        notify(req.projectId);
        throw new HttpError(e.status === 402 ? 402 : 502, 'ship24', e.message);
      }
      db.prepare('UPDATE items SET sg_voyage = ?, sg_checked_at = ?, sg_error = NULL WHERE id = ?').run(JSON.stringify(v), v.checkedAt, it.id);
      log(req, 'Looked up with Ship24', `${it.title}: ${by.container ? `container ${number}` : `B/L ${number}`}`, it.id);
      notify(req.projectId);
      respond(req, res);
    })().catch(next);
  });

  // ---- spreadsheet upload ----
  // The page reads the spreadsheet and sends its rows. Each row is a consignment: one already
  // on the tracker is updated (empty cells keep what is there), a new one is added. First every
  // row is checked and nothing is saved; with commit: true the good rows are saved together
  // and rows with a problem are skipped. A shipping line not on the list is added to it.
  const MAX_IMPORT = 1000;
  const cell = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  // A stage by its number ("5", "5. Receiving") or its name, in any case.
  const importStage = (v: unknown, fallback: string) => {
    const t = cell(v);
    if (!t) return fallback;
    const n = /^(\d{1,2})(?!\d)/.exec(t);
    if (n && Number(n[1]) >= 1 && Number(n[1]) <= STAGES.length) return STAGES[Number(n[1]) - 1];
    const named = STAGE_RENAMES[t.toLowerCase()] ?? t;
    const hit = STAGES.find((x) => x.toLowerCase() === named.toLowerCase());
    if (!hit) throw new HttpError(400, 'invalid', `No stage called “${t}”. Use its number, 1 to ${STAGES.length}.`);
    return hit;
  };
  type Planned = ImportRow & { it?: ItemRow; s?: Shipment };
  // Two spellings of one shipping line: "PIL (Pacific International Lines)" is "Pacific
  // International Lines (PIL)", "Emirates Shipping Line" is "Emirates Shipping Line (ESL)".
  // Each name counts as itself, the part outside brackets and the part inside them.
  const lineForms = (name: string) => {
    const flat = (t: string) => t.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
    const inside = /\(([^)]*)\)/.exec(name)?.[1] ?? '';
    return new Set([flat(name), flat(name.replace(/\([^)]*\)/g, '')), flat(inside)].filter(Boolean));
  };
  const sameLine = (a: string, b: string) => { const fa = lineForms(a); return [...lineForms(b)].some((f) => fa.has(f)); };
  // A money cell: a number, commas allowed; empty is nothing.
  const amountCell = (v: unknown, what: string) => {
    const t = cell(v).replace(/,/g, '');
    if (!t) return null;
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'invalid', `${what} must be a number`);
    return n;
  };
  // Puts one charge on a list in place of any of the same kind and name.
  const setCharge = (list: Charge[], c: Charge) => [...list.filter((x) => !(x.kind === c.kind && x.name.toLowerCase() === c.name.toLowerCase())), c];
  const planImport = (projectId: number, rows: unknown) => {
    if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'invalid', 'The spreadsheet has no shipments in it');
    if (rows.length > MAX_IMPORT) throw new HttpError(400, 'invalid', `Upload up to ${MAX_IMPORT} shipments at a time`);
    const lines = projectLines(db, projectId);
    const newLines: string[] = [];
    const seen = new Set<string>();
    const plan = rows.map((r: Record<string, unknown> | null, i): Planned => {
      const row = Number.isInteger(r?.row) ? Number(r!.row) : i + 2;
      const title = cell(r?.title);
      try {
        if (!title) throw new HttpError(400, 'invalid', 'No consignment number');
        if (seen.has(title.toLowerCase())) throw new HttpError(400, 'invalid', `${title} is on an earlier row too`);
        seen.add(title.toLowerCase());
        const it = one<ItemRow>(db, 'SELECT * FROM items WHERE project_id = ? AND deleted_at IS NULL AND lower(title) = lower(?)', projectId, title);
        const prevLog = it ? logOf(it) : [];
        // A line on the list under another spelling takes the list's spelling.
        const typed = cell(r?.site);
        const known = typed ? lines.find((l) => sameLine(l.name, typed))?.name ?? newLines.find((n) => sameLine(n, typed)) : undefined;
        const siteIn = known ?? typed;
        let newLine: string | null = null;
        if (siteIn && !known && siteIn.length <= 120) {
          newLines.push(siteIn);
          newLine = siteIn;
        }
        const body: Record<string, unknown> = it ? bodyOf(it, prevLog) : { site: '', info: '' };
        body.title = it ? it.title : title;
        if (siteIn) body.site = siteIn;
        if (!body.site) throw new HttpError(400, 'invalid', 'No shipping line');
        if (cell(r?.info)) body.info = cell(r?.info);
        if (cell(r?.location)) body.location = cell(r?.location);
        body.stage = importStage(r?.stage, it ? it.stage : STAGES[0]);
        for (const k of ['startDate', 'finishDate', 'eta']) if (cell(r?.[k])) body[k] = cell(r?.[k]);
        // Money is in the row's currency, USD when the column is left out or empty.
        const currency = cell(r?.currency).toUpperCase() || 'USD';
        if (!CURRENCIES.includes(currency)) throw new HttpError(400, 'invalid', `Currency must be ${CURRENCIES.slice(0, -1).join(', ')} or ${CURRENCIES.at(-1)}`);
        const taxes = amountCell(r?.taxes, 'Taxes and duties');
        const lineCharge = amountCell(r?.lineCharge, 'Shipping line charge');
        let list = (body.charges as Charge[] | undefined) ?? [];
        if (taxes !== null) list = setCharge(list, { name: 'Taxes and duties', amount: taxes, currency, kind: 'tax' });
        if (lineCharge !== null) list = setCharge(list, { name: 'Shipping line charge', amount: lineCharge, currency, kind: 'line' });
        body.charges = list;
        const dem = amountCell(r?.demurrage, 'Cost of demurrage per day');
        const sto = amountCell(r?.storage, 'Cost of storage per day');
        if (dem !== null) body.demurrageRate = { amount: dem, currency };
        if (sto !== null) body.storageRate = { amount: sto, currency };
        // The row's stage began on its start date, and its free days are that stage's.
        const free = cell(r?.freeDays);
        const startDay = cell(r?.startDate);
        if (free || startDay) {
          const log = ((body.stageLog as StageEntry[] | undefined) ?? []).filter((e) => e.stage !== body.stage);
          const was = ((body.stageLog as StageEntry[] | undefined) ?? []).find((e) => e.stage === body.stage);
          log.push({ stage: body.stage as string, enteredOn: startDay || was?.enteredOn || null, freeDays: (free || was?.freeDays) as number | null });
          body.stageLog = log;
        }
        const s = shipment(body, projectId, { exceptId: it?.id ?? 0, prevStage: it?.stage ?? null, prevLog, anyStage: true, newLines });
        const changes = it ? shipmentChanges(viewOf(it, prevLog), viewOf(s.cols, s.log)) : [];
        return { row, title: s.cols.title, action: it ? (changes.length ? 'update' : 'same') : 'add', changes, error: null, newLine, it, s };
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return { row, title, action: 'error', changes: [], error: e.message.replace(/\.$/, ''), newLine: null };
      }
    });
    // A new line counts only if a row that will be saved uses it.
    const used = new Set(plan.filter((p) => p.action !== 'error').map((p) => p.s!.cols.site.toLowerCase()));
    for (const p of plan) if (p.newLine && !used.has(p.newLine.toLowerCase())) p.newLine = null;
    return { plan, newLines: newLines.filter((n) => used.has(n.toLowerCase())) };
  };
  const importRows = (plan: Planned[]): ImportRow[] => plan.map(({ row, title, action, changes, error, newLine }) => ({ row, title, action, changes, error, newLine }));
  api.post('/items/import', only('admin'), (req, res, next) => {
    try {
      const commit = req.body?.commit === true;
      const result = tx(db, (): ImportResult => {
        const { plan, newLines } = planImport(req.projectId, req.body?.rows);
        if (!commit) return { rows: importRows(plan) };
        for (const name of newLines) {
          db.prepare('INSERT INTO shipping_lines (project_id, name) VALUES (?, ?)').run(req.projectId, name);
          log(req, 'Added shipping line', `${name} (from a spreadsheet)`);
        }
        let added = 0;
        let updated = 0;
        for (const p of plan) {
          if (p.action === 'add') { addShipment(req, p.s!); added++; }
          if (p.action === 'update') { editShipment(req, p.it!, p.s!); updated++; }
        }
        const skipped = plan.filter((p) => p.action === 'error').length;
        log(req, 'Uploaded a spreadsheet', `${plural(added, 'shipment')} added, ${updated} updated${skipped ? `, ${skipped} rows skipped` : ''}`);
        sweepDue(req.projectId);
        return { rows: importRows(plan), imported: { added, updated, skipped } };
      });
      if (!commit) return void res.json(result);
      flushNotices();
      notify(req.projectId);
      res.json({ ...snapshot(db, req.projectId, req.role, req.linkId), import: result } satisfies Snapshot);
    } catch (e) {
      unsent = [];
      next(e);
    }
  });

  // ---- files ----
  // The SAS team attaches documents to a shipment; the client can open or download them.
  // The name, type and bytes of a raw upload. Nothing typed ever becomes a path.
  const rawFile = (req: Request) => {
    let name: string;
    try { name = decodeURIComponent(req.get('x-file-name') ?? ''); } catch { name = ''; }
    name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, 200);
    if (!name) throw new HttpError(400, 'invalid', 'The file needs a name');
    const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!body.length) throw new HttpError(400, 'invalid', `${name} is empty`);
    const declared = String(req.get('x-file-type') || '').toLowerCase();
    const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(declared) ? declared : 'application/octet-stream';
    return { name, type, body };
  };
  const DOC_LABELS: Record<string, string> = { bl: 'Bill of Lading', shipping: 'Shipping Documents' };
  const docKind = (v: unknown) => {
    if (typeof v !== 'string' || !DOC_KINDS.includes(v)) throw new HttpError(400, 'invalid', 'Pick Bill of Lading or Shipping Documents');
    return v;
  };
  const saveUpload: RequestHandler = (req, res, next) => {
    let stored: string | null = null;
    try {
      const it = findItem(req);
      const { name, type, body } = rawFile(req);
      const count = num(db, 'SELECT COUNT(*) AS n FROM files WHERE item_id = ? AND feedback_id IS NULL', it.id);
      if (count >= MAX_FILES) throw new HttpError(409, 'too_many_files', `A shipment can hold ${MAX_FILES} files. Remove one first.`);
      const kind = docKind(req.get('x-file-kind') || 'shipping');
      stored = randomBytes(16).toString('hex');
      writeFileSync(join(filesDir, stored), body);
      db.prepare('INSERT INTO files (item_id, name, type, size, stored, kind) VALUES (?, ?, ?, ?, ?, ?)').run(it.id, name, type, body.length, stored, kind);
      markItemUpdated(it.id);
      log(req, 'Attached file', `${name} (${DOC_LABELS[kind]})`, it.id);
      noteChange(req, it.id, { files: [`Added to ${DOC_LABELS[kind]}: ${name}`] });
      stored = null;
      flushNotices();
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
    let stored: string | null = null;
    try {
      const { name, type, body } = rawFile(req);
      const stager = viewerOf(req.role, req.linkId);
      // Uploads abandoned a day ago (a closed tab) give way to new ones.
      for (const o of all<{ id: number; stored: string }>(db, "SELECT id, stored FROM message_files WHERE staged_by = ? AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')", stager)) {
        db.prepare('DELETE FROM message_files WHERE id = ?').run(o.id);
        try { unlinkSync(join(filesDir, o.stored)); } catch { /* already gone */ }
      }
      const count = num(db, 'SELECT COUNT(*) AS n FROM message_files WHERE project_id = ? AND staged_by = ?', req.projectId, stager);
      if (count >= MAX_CHAT_FILES) throw new HttpError(409, 'too_many_files', `A message can carry ${MAX_CHAT_FILES} files.`);
      stored = randomBytes(16).toString('hex');
      writeFileSync(join(filesDir, stored), body);
      const { lastInsertRowid } = db.prepare('INSERT INTO message_files (project_id, staged_by, name, type, size, stored) VALUES (?, ?, ?, ?, ?, ?)')
        .run(req.projectId, stager, name, type, body.length, stored);
      stored = null;
      res.status(201).json({ file: messageFileRow(one<MessageFileRow>(db, 'SELECT * FROM message_files WHERE id = ?', lastInsertRowid)!) });
    } catch (e) {
      if (stored) try { unlinkSync(join(filesDir, stored)); } catch { /* never written */ }
      next(e);
    }
  });
  const findMessageFile = (req: Request) => {
    const id = Number(req.params.id);
    const f = Number.isInteger(id) ? one<MessageFileRow>(db, 'SELECT * FROM message_files WHERE id = ? AND project_id = ?', id, req.projectId) : undefined;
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

  const findFile = (req: Request) => {
    const id = Number(req.params.id);
    const f = Number.isInteger(id) ? one<FileRow & { no: number }>(db, `SELECT f.*, i.no FROM files f JOIN items i ON i.id = f.item_id
                                                  WHERE f.id = ? AND i.project_id = ? AND i.deleted_at IS NULL`, id, req.projectId) : undefined;
    if (!f) throw new HttpError(404, 'not_found', 'File not found');
    if (f.feedback_id && req.role === 'client') {
      const owner = one<{ link_id: number }>(db, 'SELECT link_id FROM feedback WHERE id = ?', f.feedback_id)?.link_id;
      if (owner !== req.linkId) throw new HttpError(404, 'not_found', 'File not found');
    }
    return f;
  };

  // Moves a document to the other kind, when it went up under the wrong one.
  api.patch('/items/:no/files/:id', only('admin'), (req, res, next) => {
    try {
      const f = findFile(req);
      if (f.no !== Number(req.params.no) || f.feedback_id) throw new HttpError(404, 'not_found', 'File not found');
      const kind = docKind(req.body?.kind);
      if (kind !== f.kind) {
        db.prepare('UPDATE files SET kind = ? WHERE id = ?').run(kind, f.id);
        markItemUpdated(f.item_id);
        log(req, 'Moved file', `${f.name} to ${DOC_LABELS[kind]}`, f.item_id);
        noteChange(req, f.item_id, { files: [`Moved to ${DOC_LABELS[kind]}: ${f.name}`] });
        flushNotices();
        notify(req.projectId);
      }
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  api.delete('/items/:no/files/:id', only('admin'), (req, res, next) => {
    try {
      const f = findFile(req);
      if (f.no !== Number(req.params.no) || f.feedback_id) throw new HttpError(404, 'not_found', 'File not found');
      db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
      markItemUpdated(f.item_id);
      log(req, 'Removed file', f.name, f.item_id);
      noteChange(req, f.item_id, { files: [`Removed from ${DOC_LABELS[f.kind ?? 'shipping'] ?? 'documents'}: ${f.name}`] });
      flushNotices();
      try { unlinkSync(join(filesDir, f.stored)); } catch { /* already gone */ }
      notify(req.projectId);
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // Viewable types open inline in the viewer; ?download=1, or any other type, downloads.
  // Item files and message files are served the same way.
  function serveFile(req: Request, res: Response, next: NextFunction, f: { type: string; name: string; stored: string }) {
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
  const findLink = (req: Request) => {
    const id = Number(req.params.id);
    const l = Number.isInteger(id) ? one<LinkRow>(db, "SELECT * FROM links WHERE id = ? AND project_id = ? AND role = 'client'", id, req.projectId) : undefined;
    if (!l) throw new HttpError(404, 'not_found', 'Link not found');
    return l;
  };
  const days = (v: unknown, fallback: number) => {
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
    let until: number;
    if (req.body.until) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.body.until)) throw new HttpError(400, 'invalid', 'Pick a date');
      until = Date.parse(`${req.body.until}T23:59:59.999Z`);
      if (!Number.isFinite(until) || until <= Date.now()) throw new HttpError(400, 'invalid', 'Pick a date in the future');
    } else {
      const from = Math.max(Date.now(), Date.parse(l.expires_at ?? '') || 0);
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
    db.prepare('UPDATE links SET code = ? WHERE id = ?').run(newCode(db), l.id);
    endLinkSessions(l.id);
    closeLinkStreams(l.id);
    log(req, 'Gave client a new code', l.label);
  }));

  // One person at a client: a new code (signs them out, and is emailed to them) or removal.
  const findPerson = (req: Request, l: LinkRow) => {
    const id = Number(req.params.pid);
    const p = Number.isInteger(id) ? one<PersonRow>(db, 'SELECT * FROM client_people WHERE id = ? AND link_id = ?', id, l.id) : undefined;
    if (!p) throw new HttpError(404, 'not_found', 'That person is no longer on this client.');
    return p;
  };
  // Turns one person's shipment update emails on or off.
  api.post('/links/:id/people/:pid/notify', only('admin'), handle((req) => {
    const l = findLink(req);
    const p = findPerson(req, l);
    const on = req.body?.on === true;
    db.prepare('UPDATE client_people SET notify = ? WHERE id = ?').run(on ? 1 : 0, p.id);
    log(req, on ? 'Turned on update emails' : 'Turned off update emails', `${l.label}: ${p.email}`);
  }));
  api.post('/links/:id/people/:pid/remove', only('admin'), handle((req) => {
    const l = findLink(req);
    const p = findPerson(req, l);
    db.prepare('DELETE FROM client_people WHERE id = ?').run(p.id);
    endPersonSessions(p.id);
    log(req, 'Removed client access', `${l.label}: ${p.email}`);
  }));
  api.post('/links/:id/people/:pid/code', only('admin'), async (req, res, next) => {
    try {
      const l = findLink(req);
      const p = findPerson(req, l);
      const code = newCode(db);
      tx(db, () => {
        db.prepare('UPDATE client_people SET code = ? WHERE id = ?').run(code, p.id);
        endPersonSessions(p.id);
        log(req, 'Gave a client a new code', `${l.label}: ${p.email}`);
      });
      notify(req.projectId);
      if (mailReady() && linkStatus(l) === 'active') {
        try {
          await sendMail({ to: [p.email], ...personCodeEmail({ label: l.label, code: `R-${code}`, expiresAt: l.expires_at ?? '', reason: 'reset' }, baseUrl(req)), category: 'client-code' });
        } catch (e) {
          if (e instanceof MailError) throw new HttpError(502, 'mail_failed', `The new code is made, but the email to ${p.email} failed: ${e.message} Copy the code from the list instead.`);
          throw e;
        }
      }
      respond(req, res);
    } catch (e) {
      next(e);
    }
  });

  // Share a client's access by email (Mailtrap): each address joins the client's list
  // with its own code and gets that code in its own email. Someone already on the list
  // is sent their current code again. Outside handle(): no transaction is held open
  // while the mail service answers.
  api.post('/links/:id/email', only('admin'), async (req, res, next) => {
    try {
      const l = findLink(req);
      if (!mailReady()) throw new HttpError(503, 'mail_off', 'Email is not set up on this server.');
      if (linkStatus(l) !== 'active') throw new HttpError(409, 'link_ended', 'Reactivate or renew this link before sharing it.');
      const raw: unknown[] = Array.isArray(req.body.to) ? req.body.to : String(req.body.to || '').split(/[,;\s]+/);
      const to = [...new Set(raw.map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
      if (!to.length) throw new HttpError(400, 'invalid', 'Enter the email address to send it to.');
      if (to.length > 10) throw new HttpError(400, 'invalid', 'Send to 10 addresses or fewer at a time.');
      const bad = to.filter((e) => e.length > 254 || !EMAIL_RE.test(e));
      if (bad.length) throw new HttpError(400, 'invalid', `Check ${bad.join(', ')}.`);
      const elsewhere = all<{ email: string; label: string }>(db, `SELECT p.email, l.label FROM client_people p JOIN links l ON l.id = p.link_id
        WHERE p.link_id <> ? AND p.email IN (${to.map(() => '?').join(',')})`, l.id, ...to);
      if (elsewhere.length) throw new HttpError(409, 'exists', elsewhere.map((e) => `${e.email} is already on ${e.label}.`).join(' '));
      const sent: string[] = [];
      try {
        for (const email of to) {
          let p = one<PersonRow>(db, 'SELECT * FROM client_people WHERE email = ?', email);
          if (!p) {
            db.prepare('INSERT INTO client_people (link_id, email, code) VALUES (?, ?, ?)').run(l.id, email, newCode(db));
            p = one<PersonRow>(db, 'SELECT * FROM client_people WHERE email = ?', email)!;
          }
          await sendMail({ to: [email], ...personCodeEmail({ label: l.label, code: `R-${p.code}`, expiresAt: l.expires_at ?? '', reason: 'shared' }, baseUrl(req)) });
          sent.push(email);
        }
      } catch (e) {
        if (sent.length) log(req, 'Emailed client access', `${l.label} to ${sent.join(', ')}`);
        notify(req.projectId);
        if (e instanceof MailError) throw new HttpError(502, 'mail_failed', `${sent.length ? `Sent to ${sent.join(', ')}. ` : ''}${e.message}`);
        throw e;
      }
      log(req, 'Emailed client access', `${l.label} to ${sent.join(', ')}`);
      notify(req.projectId);
      res.json({ sent });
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
      // Their own code comes with the invite, so they can sign in straight away.
      const code = newCode(db);
      db.prepare('INSERT INTO team_members (project_id, email, added_by, code) VALUES (?, ?, ?, ?)').run(req.projectId, email, by, code);
      log(req, 'Added team member', email);
      let invited = false;
      if (mailReady()) {
        try {
          await sendMail({ to: [email], ...teamCodeEmail(`R-${code}`, baseUrl(req), by), category: 'team-invite' });
          invited = true;
        } catch (e) {
          if (!(e instanceof MailError)) throw e;
        }
      }
      res.json({ ...snapshot(db, req.projectId, req.role, req.linkId), added: { email, invited } } satisfies Snapshot);
    } catch (e) {
      next(e);
    }
  });

  // Turns a team member's alert emails on or off.
  api.post('/team/notify', only('admin'), handle((req) => {
    const email = cleanEmail(req.body.email);
    const on = req.body?.on === true;
    const r = db.prepare('UPDATE team_members SET notify = ? WHERE project_id = ? AND email = ?').run(on ? 1 : 0, req.projectId, email);
    if (!r.changes) throw new HttpError(404, 'not_found', `${email || 'That email'} is not on the team.`);
    log(req, on ? 'Turned on alert emails' : 'Turned off alert emails', email);
  }));

  // Removing someone signs them out everywhere at once. Nobody removes themselves, so
  // the list cannot be emptied from inside (the backup code still works if it were).
  api.post('/team/remove', only('admin'), handle((req) => {
    const email = cleanEmail(req.body.email);
    if (email && email === loadSession(req)?.email) throw new HttpError(400, 'self', 'You can’t remove yourself. Ask a colleague to do it.');
    const gone = db.prepare('DELETE FROM team_members WHERE project_id = ? AND email = ?').run(req.projectId, email);
    if (!gone.changes) throw new HttpError(404, 'not_found', `${email || 'That email'} is not on the team.`);
    db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE role = 'admin' AND email = ? AND ended_at IS NULL").run(email);
    log(req, 'Removed team member', email);
  }));

  app.use('/api/p', api);

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  if (webDist && existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get('*', (req, res) => res.sendFile(join(webDist, 'index.html')));
  }

  // Express knows an error handler by its four parameters, so `next` stays though unused.
  app.use((err: Error & { type?: string }, req: Request, res: Response, next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid', message: 'Bad JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'Files can be up to 25 MB each' });
    console.error(err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong' });
  });

  return app;
}
