import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomInt } from 'node:crypto';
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
-- draft -> awaiting -> approved | changes | rejected -> (resubmit) awaiting at version+1.
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  no INTEGER NOT NULL,
  site TEXT NOT NULL,
  title TEXT NOT NULL,
  info TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'In progress',
  pct INTEGER NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','awaiting','approved','changes','rejected')),
  version INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT,
  change_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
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
  decision TEXT CHECK (decision IN ('approved','changes','rejected')),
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

-- Notes and recommendations a client leaves on an item, kept apart from the
-- conversation. Private to that client and the team. links is a JSON array of
-- http(s) URLs; files point here through files.feedback_id.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  link_id INTEGER NOT NULL REFERENCES links(id),
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  links TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS feedback_item ON feedback(item_id, id);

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

-- Messaging, apart from items: the team and each client talk in one private
-- conversation (link_id = that client), and the team can write to every client at
-- once (link_id NULL). One send to several clients is one row per client sharing a
-- batch; files hang on the batch.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  link_id INTEGER REFERENCES links(id),
  author TEXT NOT NULL CHECK (author IN ('client','team')),
  text TEXT NOT NULL DEFAULT '',
  batch TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS messages_project ON messages(project_id, id);
CREATE INDEX IF NOT EXISTS messages_batch ON messages(batch);

-- Files on messages. staged_by is set while a file is uploaded but its message is not
-- sent yet ('admin' or 'link:<id>'); only its uploader can see it then.
CREATE TABLE IF NOT EXISTS message_files (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  batch TEXT,
  staged_by TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  stored TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS message_files_batch ON message_files(batch);

-- How far each side has read the messages: 'link:<id>' for a client, 'admin@<link id>'
-- for the team in that client's conversation.
CREATE TABLE IF NOT EXISTS message_reads (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  viewer TEXT NOT NULL,
  last_message_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, viewer)
);

-- A team inbox clear hides a thread only from the team, through the message id
-- present when it was cleared. Later messages start a fresh inbox view; undo removes
-- the marker and restores the full history. Client conversations are not changed.
CREATE TABLE IF NOT EXISTS chat_clears (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  thread TEXT NOT NULL,
  through_message_id INTEGER NOT NULL,
  PRIMARY KEY (project_id, thread)
);

-- One-time production inbox reset. Kept separately from manual clears so the team
-- can restore pre-deploy conversations without undoing later inbox choices.
CREATE TABLE IF NOT EXISTS chat_inbox_reset_threads (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  thread TEXT NOT NULL,
  through_message_id INTEGER NOT NULL,
  PRIMARY KEY (project_id, thread)
);
CREATE TABLE IF NOT EXISTS chat_inbox_reset_migrations (
  name TEXT PRIMARY KEY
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

function resetProductionChatInbox(db) {
  tx(db, () => {
    const name = 'fresh-team-inbox-v1';
    if (db.prepare('SELECT 1 FROM chat_inbox_reset_migrations WHERE name = ?').get(name)) return;
    const save = db.prepare('INSERT INTO chat_inbox_reset_threads (project_id, thread, through_message_id) VALUES (?, ?, ?)');
    for (const project of db.prepare('SELECT id FROM projects').all()) {
      for (const row of db.prepare('SELECT link_id FROM messages WHERE project_id = ? AND link_id IS NOT NULL GROUP BY link_id').all(project.id)) {
        const latest = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND (link_id = ? OR link_id IS NULL)')
          .get(project.id, row.link_id).id;
        if (latest) save.run(project.id, String(row.link_id), latest);
      }
      const latestBroadcast = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND link_id IS NULL')
        .get(project.id).id;
      if (latestBroadcast) save.run(project.id, 'all', latestBroadcast);
    }
    db.prepare('INSERT INTO chat_inbox_reset_migrations (name) VALUES (?)').run(name);
  });
}

// Adds the client-access columns to a database created before they existed,
// and gives any older active client link a code and a 30-day expiry.
function migrate(db) {
  // projects.team_seen_at: when the last team page closed, for the client's "Last active".
  const projectCols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  if (!projectCols.has('team_seen_at')) db.exec('ALTER TABLE projects ADD COLUMN team_seen_at TEXT');
  // The team's own code once they reset it (digits; NULL = ADMIN_CODE), and where it was emailed.
  if (!projectCols.has('admin_code')) db.exec('ALTER TABLE projects ADD COLUMN admin_code TEXT');
  if (!projectCols.has('admin_email')) db.exec('ALTER TABLE projects ADD COLUMN admin_email TEXT');
  // The SAS team: each person signs in with their own email and an emailed code.
  // sessions.email is who a team session belongs to (NULL = signed in with the backup code).
  db.exec(`CREATE TABLE IF NOT EXISTS team_members (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    added_by TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (project_id, email)
  )`);
  const sessionCols = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name));
  if (!sessionCols.has('email')) db.exec('ALTER TABLE sessions ADD COLUMN email TEXT');
  // Who did what on the team side: one row per change, with the member's email (or
  // "backup code"). detail is plain text, one line per changed field. Never edited or deleted.
  db.exec(`CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id),
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    before_state TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX IF NOT EXISTS activity_project ON activity(project_id, id);
  CREATE INDEX IF NOT EXISTS activity_item ON activity(item_id, id);`);
  // activity.before_state: a shipment as it was before an edit, so back-to-back autosaves
  // by one person fold into one entry (first value → latest value).
  const activityCols = new Set(db.prepare('PRAGMA table_info(activity)').all().map((c) => c.name));
  if (!activityCols.has('before_state')) db.exec('ALTER TABLE activity ADD COLUMN before_state TEXT');
  // messages.sent_by: the team member who sent a team message (NULL for clients and older messages).
  const messageCols = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
  if (!messageCols.has('sent_by')) db.exec('ALTER TABLE messages ADD COLUMN sent_by TEXT');
  const itemCols = new Set(db.prepare('PRAGMA table_info(items)').all().map((c) => c.name));
  if (!itemCols.has('created_at')) {
    db.exec('ALTER TABLE items ADD COLUMN created_at TEXT');
    db.exec('UPDATE items SET created_at = updated_at WHERE created_at IS NULL');
  }
  if (!itemCols.has('deleted_at')) db.exec('ALTER TABLE items ADD COLUMN deleted_at TEXT');
  // Shipment fields: planned start and finish (YYYY-MM-DD, optional) and the taxes and
  // charges due on it, a JSON list of { name, amount, currency }. Information only.
  if (!itemCols.has('start_date')) db.exec('ALTER TABLE items ADD COLUMN start_date TEXT');
  if (!itemCols.has('finish_date')) db.exec('ALTER TABLE items ADD COLUMN finish_date TEXT');
  // ETA: the expected arrival day, picked on a calendar. Later drives WhatsApp notices.
  if (!itemCols.has('eta')) db.exec('ALTER TABLE items ADD COLUMN eta TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS shipping_lines (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS shipping_lines_name ON shipping_lines (project_id, lower(name));`);
  if (!itemCols.has('charges')) db.exec("ALTER TABLE items ADD COLUMN charges TEXT NOT NULL DEFAULT '[]'");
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

  allowRejected(db);

  // files.feedback_id: set on a file a client attached to their feedback; NULL for the
  // team's review files. reads.last_feedback_id: how far the team has seen feedback.
  const fileCols = new Set(db.prepare('PRAGMA table_info(files)').all().map((c) => c.name));
  if (!fileCols.has('feedback_id')) db.exec('ALTER TABLE files ADD COLUMN feedback_id INTEGER REFERENCES feedback(id)');
  db.exec('CREATE INDEX IF NOT EXISTS files_feedback ON files(feedback_id)');
  const readCols = new Set(db.prepare('PRAGMA table_info(reads)').all().map((c) => c.name));
  if (!readCols.has('last_feedback_id')) db.exec('ALTER TABLE reads ADD COLUMN last_feedback_id INTEGER NOT NULL DEFAULT 0');

  moveCommentsToMessages(db);

  if (process.env.NODE_ENV === 'production') resetProductionChatInbox(db);

  const old = db.prepare("SELECT id FROM links WHERE role = 'client' AND code IS NULL").all();
  const fill = db.prepare("UPDATE links SET code = ?, expires_at = ?, label = CASE WHEN label = '' THEN 'Client' ELSE label END WHERE id = ?");
  for (const l of old) fill.run(newCode(), new Date(Date.now() + DEFAULT_DAYS * DAY).toISOString(), l.id);
}

// Messages used to be comments on items. They move, once, into the messages table with
// their thread, author, text and time; files that rode on them move too. Everything
// moved counts as read, so nobody opens the new chat to a pile of old unread.
function moveCommentsToMessages(db) {
  const rows = db.prepare(`SELECT e.*, i.project_id FROM events e JOIN items i ON i.id = e.item_id
                           WHERE e.kind = 'comment' ORDER BY e.id`).all();
  if (!rows.length) return;
  const fileCols = new Set(db.prepare('PRAGMA table_info(files)').all().map((c) => c.name));
  const add = db.prepare('INSERT INTO messages (project_id, link_id, author, text, batch, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  tx(db, () => {
    for (const e of rows) {
      const batch = e.batch || randomBytes(8).toString('hex');
      add.run(e.project_id, e.link_id, e.author, e.text, batch, e.created_at);
      if (e.batch && fileCols.has('batch')) {
        for (const fl of db.prepare('SELECT * FROM files WHERE batch = ?').all(e.batch)) {
          db.prepare('INSERT INTO message_files (project_id, batch, name, type, size, stored, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(e.project_id, batch, fl.name, fl.type, fl.size, fl.stored, fl.created_at);
          db.prepare('DELETE FROM files WHERE id = ?').run(fl.id);
        }
      }
    }
    db.prepare("DELETE FROM events WHERE kind = 'comment'").run();
    const mark = db.prepare(`INSERT INTO message_reads (project_id, viewer, last_message_id) VALUES (?, ?, ?)
                              ON CONFLICT (project_id, viewer) DO UPDATE SET last_message_id = MAX(last_message_id, excluded.last_message_id)`);
    for (const p of db.prepare('SELECT project_id, MAX(id) AS last FROM messages GROUP BY project_id').all()) {
      for (const l of db.prepare("SELECT id FROM links WHERE project_id = ? AND role = 'client'").all(p.project_id)) {
        mark.run(p.project_id, `link:${l.id}`, p.last);
        mark.run(p.project_id, `admin@${l.id}`, p.last);
      }
    }
  });
}

// "rejected" joined the review outcomes after the first databases were made. SQLite cannot
// change a CHECK in place, so items and events are rebuilt with the wider rule: same
// columns, same rows, same ids, indexes recreated. Foreign keys are paused for the swap
// and verified before the commit.
function allowRejected(db) {
  const sqlOf = (t) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t).sql;
  const todo = ['items', 'events'].filter((t) => !sqlOf(t).includes("'rejected'"));
  if (!todo.length) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(db, () => {
      for (const t of todo) {
        const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(t).map((r) => r.sql);
        const sql = sqlOf(t)
          .replace("'approved','changes')", "'approved','changes','rejected')")
          .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?("?)\w+\1/, `CREATE TABLE ${t}__new`);
        db.exec(sql);
        db.exec(`INSERT INTO ${t}__new SELECT * FROM ${t}`);
        db.exec(`DROP TABLE ${t}`);
        db.exec(`ALTER TABLE ${t}__new RENAME TO ${t}`);
        for (const i of indexes) db.exec(i);
      }
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('foreign key check failed after widening review outcomes');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// The shipping lines a tracker starts with. SAS adds, renames and removes lines after that.
export const DEFAULT_LINES = [
  'MSC (Mediterranean Shipping Company)', 'Maersk', 'CMA CGM', 'Ocean Network Express (ONE)',
  'Pacific International Lines (PIL)', 'Emirates Shipping Line (ESL)', 'Shipping Corporation of India (SCI)',
  'Diamond Shipping Services (DSS)'
];

// A project's shipping lines, oldest first. The first time a project is read it gets the
// default list, and any line already typed on a shipment joins it: "MSC" or "ONE" are
// matched to the full name, anything else is added as it is.
export function projectLines(db, projectId) {
  const read = () => db.prepare('SELECT id, name FROM shipping_lines WHERE project_id = ? ORDER BY id').all(projectId);
  const have = read();
  if (have.length) return have;
  // Every step is safe to repeat, so this needs no transaction of its own (callers may be in one).
  {
    const add = db.prepare('INSERT OR IGNORE INTO shipping_lines (project_id, name) VALUES (?, ?)');
    for (const name of DEFAULT_LINES) add.run(projectId, name);
    const used = db.prepare("SELECT DISTINCT site FROM items WHERE project_id = ? AND site != ''").all(projectId).map((r) => r.site);
    const key = (s) => s.trim().toLowerCase();
    for (const site of used) {
      const hit = DEFAULT_LINES.find((n) => {
        const m = n.match(/^(.*?) \((.*)\)$/);
        return [n, ...(m ? [m[1], m[2]] : [])].some((alias) => key(alias) === key(site));
      });
      if (hit) db.prepare('UPDATE items SET site = ? WHERE project_id = ? AND site = ?').run(hit, projectId, site);
      else add.run(projectId, site.trim());
    }
  }
  return read();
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
