import { DatabaseSync } from 'node:sqlite';
import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  update_label TEXT NOT NULL DEFAULT '',
  source_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Client access: one row per client link. A link alone opens nothing; the client
-- also enters its 6-digit code. active = 0 means revoked. Admin rows are legacy.
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  role TEXT NOT NULL CHECK (role IN ('client','admin')),
  token TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS links_project_role ON links(project_id, role, active);

-- version 0 = never submitted. status follows the review lifecycle:
-- draft -> awaiting -> approved | changes -> (resubmit) awaiting at version+1.
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  no INTEGER NOT NULL,
  site TEXT NOT NULL,
  title TEXT NOT NULL,
  info TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'In progress',
  pct INTEGER NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','awaiting','approved','changes')),
  version INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT,
  change_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (project_id, no)
);

-- The conversation and history of an item. Comments never change status;
-- decisions apply to exactly one version; undone decisions stay for audit.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('comment','decision','submitted')),
  author TEXT NOT NULL CHECK (author IN ('client','team')),
  decision TEXT CHECK (decision IN ('approved','changes')),
  text TEXT NOT NULL DEFAULT '',
  undone INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS events_item ON events(item_id, id);

-- A signed-in browser. Only a hash of the cookie value is stored. A session lasts
-- until logout; a client session also ends when its link is revoked or expires.
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('client','admin')),
  project_id INTEGER NOT NULL REFERENCES projects(id),
  link_id INTEGER REFERENCES links(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_link ON sessions(link_id, ended_at);

-- Files the team attaches to an item for review. The bytes live on disk under
-- stored, a random name, so nothing a user typed ever becomes a path.
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  stored TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS files_item ON files(item_id, id);

-- How far each viewer has read each item's conversation. viewer is 'admin' (the
-- team shares one read state) or 'link:<id>' for a client.
CREATE TABLE IF NOT EXISTS reads (
  viewer TEXT NOT NULL,
  item_id INTEGER NOT NULL REFERENCES items(id),
  last_event_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (viewer, item_id)
);
`;

export const DAY = 24 * 60 * 60 * 1000;
export const DEFAULT_DAYS = 30;

// Codes are shown as R-123456; only the six digits are stored and compared.
export function normaliseCode(v) {
  const digits = String(v ?? '').replace(/\D/g, '');
  return digits.length === 6 ? digits : null;
}

export function linkStatus(l, now = Date.now()) {
  if (!l.active) return 'revoked';
  if (l.expires_at && Date.parse(l.expires_at) <= now) return 'expired';
  return 'active';
}

// Adds the client-access columns to a database created before they existed,
// and gives any older active client link a code and a 30-day expiry.
function migrate(db) {
  // projects.team_seen_at: when the last team page closed, for the client's "Last active".
  const projectCols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  if (!projectCols.has('team_seen_at')) db.exec('ALTER TABLE projects ADD COLUMN team_seen_at TEXT');
  const cols = new Set(db.prepare('PRAGMA table_info(links)').all().map((c) => c.name));
  for (const [name, type] of [['label', "TEXT NOT NULL DEFAULT ''"], ['code', 'TEXT'], ['expires_at', 'TEXT'], ['last_used_at', 'TEXT']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE links ADD COLUMN ${name} ${type}`);
  }
  // events.link_id is the client thread a message belongs to. A client's own messages
  // and decisions carry their link; a team message carries its recipient, or NULL
  // when it went to all clients. Messages from before threads belong to the client
  // link in use now (the newest active one), since replaced links were the same client.
  const eventCols = new Set(db.prepare('PRAGMA table_info(events)').all().map((c) => c.name));
  if (!eventCols.has('link_id')) db.exec('ALTER TABLE events ADD COLUMN link_id INTEGER REFERENCES links(id)');
  db.exec(`UPDATE events SET link_id = (SELECT id FROM links WHERE role = 'client' ORDER BY active DESC, id DESC LIMIT 1)
           WHERE author = 'client' AND link_id IS NULL`);

  const old = db.prepare("SELECT id FROM links WHERE role = 'client' AND code IS NULL").all();
  const fill = db.prepare("UPDATE links SET code = ?, expires_at = ?, label = CASE WHEN label = '' THEN 'Client' ELSE label END WHERE id = ?");
  for (const l of old) fill.run(newCode(), new Date(Date.now() + DEFAULT_DAYS * DAY).toISOString(), l.id);
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// No look-alike characters, so a link read aloud or retyped still works.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export function newToken() {
  let t = '';
  for (let i = 0; i < 22; i++) t += ALPHABET[randomInt(ALPHABET.length)];
  return t;
}

// Never hands out the admin code's digits as a client code.
export function newCode(avoid = adminDigits()) {
  let c;
  do c = String(randomInt(0, 1000000)).padStart(6, '0'); while (c === avoid);
  return c;
}

export function adminDigits() {
  const d = normaliseCode(process.env.ADMIN_CODE || 'R-200288');
  if (!d) throw new Error('ADMIN_CODE must look like R-123456');
  return d;
}

export function createClientLink(db, projectId, { label = 'Client', days = DEFAULT_DAYS } = {}) {
  const token = newToken();
  const code = newCode();
  const expiresAt = new Date(Date.now() + days * DAY).toISOString();
  const { lastInsertRowid } = db
    .prepare("INSERT INTO links (project_id, role, token, label, code, expires_at) VALUES (?, 'client', ?, ?, ?, ?)")
    .run(projectId, token, label, code, expiresAt);
  return { id: Number(lastInsertRowid), token, code: `R-${code}`, expiresAt };
}
