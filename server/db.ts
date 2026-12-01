import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LinkStatus } from '../shared/api.ts';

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
export function normaliseCode(v: unknown): string | null {
  const digits = String(v ?? '').replace(/\D/g, '');
  return digits.length === 6 ? digits : null;
}

// Anything with a link's active flag and expiry: a links row, or a session joined to its link.
export function linkStatus(l: { active: number | null; expires_at: string | null }, now = Date.now()): LinkStatus {
  if (!l.active) return 'revoked';
  if (l.expires_at && Date.parse(l.expires_at) <= now) return 'expired';
  return 'active';
}

function resetProductionChatInbox(db: DatabaseSync) {
  tx(db, () => {
    const name = 'fresh-team-inbox-v1';
    if (db.prepare('SELECT 1 FROM chat_inbox_reset_migrations WHERE name = ?').get(name)) return;
    const save = db.prepare('INSERT INTO chat_inbox_reset_threads (project_id, thread, through_message_id) VALUES (?, ?, ?)');
    for (const project of db.prepare('SELECT id FROM projects').all() as { id: number }[]) {
      const threads = db.prepare('SELECT link_id FROM messages WHERE project_id = ? AND link_id IS NOT NULL GROUP BY link_id').all(project.id) as { link_id: number }[];
      for (const row of threads) {
        const latest = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND (link_id = ? OR link_id IS NULL)')
          .get(project.id, row.link_id) as { id: number }).id;
        if (latest) save.run(project.id, String(row.link_id), latest);
      }
      const latestBroadcast = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE project_id = ? AND link_id IS NULL')
        .get(project.id) as { id: number }).id;
      if (latestBroadcast) save.run(project.id, 'all', latestBroadcast);
    }
    db.prepare('INSERT INTO chat_inbox_reset_migrations (name) VALUES (?)').run(name);
  });
}

// The column names a table has now.
const columns = (db: DatabaseSync, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));

// Adds the client-access columns to a database created before they existed,
// and gives any older active client link a code and a 30-day expiry.
function migrate(db: DatabaseSync) {
  // projects.team_seen_at: when the last team page closed, for the client's "Last active".
  const projectCols = columns(db, 'projects');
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
  if (!columns(db, 'sessions').has('email')) db.exec('ALTER TABLE sessions ADD COLUMN email TEXT');
  // Each team member's own code: it stays the same (so a password manager can keep it)
  // until they ask for a new one by email. NULL until they first get one.
  if (!columns(db, 'team_members').has('code')) db.exec('ALTER TABLE team_members ADD COLUMN code TEXT');
  // The people at a client: each has their own code, so one can be reset or removed
  // without touching the others. An address belongs to one client.
  db.exec(`CREATE TABLE IF NOT EXISTS client_people (
    id INTEGER PRIMARY KEY,
    link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_used_at TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS client_people_link ON client_people(link_id)');
  // Shipment updates by email: on for everyone until they (or the team) turn it off.
  if (!columns(db, 'client_people').has('notify')) db.exec('ALTER TABLE client_people ADD COLUMN notify INTEGER NOT NULL DEFAULT 1');
  if (!columns(db, 'team_members').has('notify')) db.exec('ALTER TABLE team_members ADD COLUMN notify INTEGER NOT NULL DEFAULT 1');
  // sessions.person_id: which person at a client signed in (NULL = the link's shared code).
  if (!columns(db, 'sessions').has('person_id')) db.exec('ALTER TABLE sessions ADD COLUMN person_id INTEGER');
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
  if (!columns(db, 'activity').has('before_state')) db.exec('ALTER TABLE activity ADD COLUMN before_state TEXT');
  // Shipment notices for the bell: a shipment added, due within 3 days, or at its last stage.
  // dedupe stops a repeat of the same notice (one "due" per shipment and finish date); NULL
  // never clashes. Read state is per viewer: everything through a "mark all read", plus
  // single notices opened since.
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id),
    kind TEXT NOT NULL CHECK (kind IN ('created','due_soon','finalized')),
    text TEXT NOT NULL,
    dedupe TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (project_id, dedupe)
  );
  CREATE INDEX IF NOT EXISTS notifications_project ON notifications(project_id, id);
  CREATE TABLE IF NOT EXISTS notification_marks (
    viewer TEXT PRIMARY KEY,
    through_id INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS notification_reads (
    viewer TEXT NOT NULL,
    notification_id INTEGER NOT NULL,
    PRIMARY KEY (viewer, notification_id)
  );`);
  // messages.sent_by: the team member who sent a team message (NULL for clients and older messages).
  if (!columns(db, 'messages').has('sent_by')) db.exec('ALTER TABLE messages ADD COLUMN sent_by TEXT');
  const itemCols = columns(db, 'items');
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
  // Port Exit: the truck that loaded the cargo (plate), the container number and its tag.
  for (const c of ['exit_plate', 'exit_container', 'exit_tag']) if (!itemCols.has(c)) db.exec(`ALTER TABLE items ADD COLUMN ${c} TEXT`);
  // Where the cargo is now, as SAS types it ("port Dar-Es-Salaam").
  if (!itemCols.has('location')) db.exec('ALTER TABLE items ADD COLUMN location TEXT');
  // The B/L number, and live tracking (server/ship24.ts): the voyage last looked up (JSON),
  // when, and the last error. sg_id was ShipsGo's, no longer used and kept so no column is
  // dropped from a live database.
  for (const [c, t] of [['bl_number', 'TEXT'], ['sg_id', 'INTEGER'], ['sg_voyage', 'TEXT'], ['sg_checked_at', 'TEXT'], ['sg_error', 'TEXT']]) {
    if (!itemCols.has(c)) db.exec(`ALTER TABLE items ADD COLUMN ${c} ${t}`);
  }
  // The public tracking ID: 10 random hex digits (40 bits), shown as SAS-XXXXX-XXXXX. Anyone
  // holding it sees the shipment's progress at /t/<id>, without signing in. The trigger gives
  // every new shipment one, however it is added (the form, an Excel upload, the seed).
  if (!itemCols.has('track_code')) db.exec('ALTER TABLE items ADD COLUMN track_code TEXT');
  db.exec(`UPDATE items SET track_code = upper(hex(randomblob(5))) WHERE track_code IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS items_track_code ON items (track_code);
  CREATE TRIGGER IF NOT EXISTS items_track_code_new AFTER INSERT ON items WHEN NEW.track_code IS NULL
  BEGIN UPDATE items SET track_code = upper(hex(randomblob(5))) WHERE id = NEW.id; END;`);
  // Daily demurrage and storage rates, typed by SAS (an amount and its currency, or NULL).
  for (const [c, t] of [['demurrage_rate', 'REAL'], ['demurrage_currency', 'TEXT'], ['storage_rate', 'REAL'], ['storage_currency', 'TEXT']]) {
    if (!itemCols.has(c)) db.exec(`ALTER TABLE items ADD COLUMN ${c} ${t}`);
  }
  // The day a shipment entered each stage it reached, and the free days that stage allows.
  // Rows past the current stage are removed when the shipment is saved.
  const hadStages = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_stages'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS item_stages (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    entered_on TEXT,
    free_days INTEGER,
    PRIMARY KEY (item_id, stage)
  )`);
  if (!hadStages) backfillStageDates(db);
  // Exchange rates against one base currency (USD), fetched every two days (see fx.ts).
  db.exec(`CREATE TABLE IF NOT EXISTS fx_rates (
    base TEXT PRIMARY KEY,
    rates TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    source_updated TEXT
  )`);
  const cols = columns(db, 'links');
  for (const [name, type] of [['label', "TEXT NOT NULL DEFAULT ''"], ['code', 'TEXT'], ['expires_at', 'TEXT'], ['last_used_at', 'TEXT']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE links ADD COLUMN ${name} ${type}`);
  }
  // events.link_id is the client thread a message belongs to. A client's own messages
  // and decisions carry their link; a team message carries its recipient, or NULL
  // when it went to all clients. Messages from before threads belong to the client
  // link in use now (the newest active one), since replaced links were the same client.
  if (!columns(db, 'events').has('link_id')) db.exec('ALTER TABLE events ADD COLUMN link_id INTEGER REFERENCES links(id)');
  db.exec(`UPDATE events SET link_id = (SELECT id FROM links WHERE role = 'client' ORDER BY active DESC, id DESC LIMIT 1)
           WHERE author = 'client' AND link_id IS NULL`);

  allowRejected(db);
  widenNoticeKinds(db);
  // notifications.actor: who made a change (a team member is not emailed their own);
  // notifications.state: what a change notice was worked out from, while it can still grow.
  for (const c of ['actor', 'state']) if (!columns(db, 'notifications').has(c)) db.exec(`ALTER TABLE notifications ADD COLUMN ${c} TEXT`);

  // files.feedback_id: set on a file a client attached to their feedback; NULL for the
  // team's review files. reads.last_feedback_id: how far the team has seen feedback.
  if (!columns(db, 'files').has('feedback_id')) db.exec('ALTER TABLE files ADD COLUMN feedback_id INTEGER REFERENCES feedback(id)');
  db.exec('CREATE INDEX IF NOT EXISTS files_feedback ON files(feedback_id)');
  // files.kind: a shipment document is a bill of lading ('bl') or a shipping document
  // ('shipping', the default and what every earlier file became). NULL on feedback files.
  if (!columns(db, 'files').has('kind')) {
    db.exec('ALTER TABLE files ADD COLUMN kind TEXT');
    db.exec("UPDATE files SET kind = 'shipping' WHERE feedback_id IS NULL");
  }
  if (!columns(db, 'reads').has('last_feedback_id')) db.exec('ALTER TABLE reads ADD COLUMN last_feedback_id INTEGER NOT NULL DEFAULT 0');

  moveCommentsToMessages(db);
  renameStage(db, 'Origin Loading & Port Handling', 'Origin & Port Loading');

  if (process.env.NODE_ENV === 'production') resetProductionChatInbox(db);

  const old = db.prepare("SELECT id FROM links WHERE role = 'client' AND code IS NULL").all() as { id: number }[];
  const fill = db.prepare("UPDATE links SET code = ?, expires_at = ?, label = CASE WHEN label = '' THEN 'Client' ELSE label END WHERE id = ?");
  for (const l of old) fill.run(newCode(db), new Date(Date.now() + DEFAULT_DAYS * DAY).toISOString(), l.id);
}

// Rows of the old comment model, read once by the move below.
type OldComment = {
  id: number;
  project_id: number;
  link_id: number | null;
  author: string;
  text: string;
  created_at: string;
  batch?: string | null;
};
type OldFile = { id: number; name: string; type: string; size: number; stored: string; created_at: string };

// Messages used to be comments on items. They move, once, into the messages table with
// their thread, author, text and time; files that rode on them move too. Everything
// moved counts as read, so nobody opens the new chat to a pile of old unread.
function moveCommentsToMessages(db: DatabaseSync) {
  const rows = db.prepare(`SELECT e.*, i.project_id FROM events e JOIN items i ON i.id = e.item_id
                           WHERE e.kind = 'comment' ORDER BY e.id`).all() as OldComment[];
  if (!rows.length) return;
  const fileCols = columns(db, 'files');
  const add = db.prepare('INSERT INTO messages (project_id, link_id, author, text, batch, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  tx(db, () => {
    for (const e of rows) {
      const batch = e.batch || randomBytes(8).toString('hex');
      add.run(e.project_id, e.link_id, e.author, e.text, batch, e.created_at);
      if (e.batch && fileCols.has('batch')) {
        for (const fl of db.prepare('SELECT * FROM files WHERE batch = ?').all(e.batch) as OldFile[]) {
          db.prepare('INSERT INTO message_files (project_id, batch, name, type, size, stored, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(e.project_id, batch, fl.name, fl.type, fl.size, fl.stored, fl.created_at);
          db.prepare('DELETE FROM files WHERE id = ?').run(fl.id);
        }
      }
    }
    db.prepare("DELETE FROM events WHERE kind = 'comment'").run();
    const mark = db.prepare(`INSERT INTO message_reads (project_id, viewer, last_message_id) VALUES (?, ?, ?)
                              ON CONFLICT (project_id, viewer) DO UPDATE SET last_message_id = MAX(last_message_id, excluded.last_message_id)`);
    const lasts = db.prepare('SELECT project_id, MAX(id) AS last FROM messages GROUP BY project_id').all() as { project_id: number; last: number }[];
    for (const p of lasts) {
      for (const l of db.prepare("SELECT id FROM links WHERE project_id = ? AND role = 'client'").all(p.project_id) as { id: number }[]) {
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
function allowRejected(db: DatabaseSync) {
  const sqlOf = (t: string) => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) as { sql: string }).sql;
  const todo = ['items', 'events'].filter((t) => !sqlOf(t).includes("'rejected'"));
  if (!todo.length) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(db, () => {
      for (const t of todo) {
        const indexes = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(t) as { sql: string }[])
          .map((r) => r.sql);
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

// Stage entry days for shipments made before they were recorded, read from the activity
// log: the day each "Stage: … → X" change (or "Added shipment …, at X") was saved, in Dar
// es Salaam time. A stage with no such line has no day; SAS can type one in.
function backfillStageDates(db: DatabaseSync) {
  const darDay = (iso: string) => new Date(Date.parse(iso) + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const items = db.prepare('SELECT id FROM items WHERE deleted_at IS NULL').all() as { id: number }[];
  const logOf = db.prepare('SELECT action, detail, created_at FROM activity WHERE item_id = ? ORDER BY id');
  const ins = db.prepare('INSERT OR REPLACE INTO item_stages (item_id, stage, entered_on) VALUES (?, ?, ?)');
  tx(db, () => {
    for (const { id } of items) {
      const seen = new Map<string, string>();
      for (const a of logOf.all(id) as { action: string; detail: string; created_at: string }[]) {
        const added = a.action === 'Added shipment' ? /, at (.+)$/.exec(a.detail) : null;
        if (added) seen.set(added[1], darDay(a.created_at));
        for (const line of a.detail.split('\n')) {
          const m = /^Stage: .+ → (.+)$/.exec(line);
          if (m) seen.set(m[1], darDay(a.created_at));
        }
      }
      for (const [stage, d] of seen) ins.run(id, stage, d);
    }
  });
}

// A stage renamed after shipments were saved under its old name: their current stage, the
// stages they reached, and the "before" copy an edit keeps to fold later edits into one
// history line (it lists free days by stage name). Entries already written, notices
// included, keep the words they were written with. Safe to run on every start.
function renameStage(db: DatabaseSync, from: string, to: string) {
  tx(db, () => {
    db.prepare('UPDATE items SET stage = ? WHERE stage = ?').run(to, from);
    db.prepare('UPDATE item_stages SET stage = ? WHERE stage = ?').run(to, from);
    db.prepare('UPDATE activity SET before_state = REPLACE(before_state, ?, ?) WHERE before_state LIKE ?').run(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1), `%${from}%`);
  });
}

// Two notice kinds joined later: a shipment moving to a new stage, and its free days
// running out. The CHECK on notifications.kind is widened the same way as allowRejected.
function widenNoticeKinds(db: DatabaseSync) {
  const sqlOf = () => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get() as { sql: string }).sql;
  if (sqlOf().includes("'charges'")) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(db, () => {
      const indexes = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notifications' AND sql IS NOT NULL").all() as { sql: string }[])
        .map((r) => r.sql);
      const sql = sqlOf()
        .replace(/'created','due_soon','finalized'(,'stage','free_days')?\)/, "'created','due_soon','finalized','stage','free_days','change','charges')")
        .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?("?)\w+\1/, 'CREATE TABLE notifications__new');
      if (!sql.includes("'charges'")) throw new Error('could not widen notification kinds');
      db.exec(sql);
      db.exec('INSERT INTO notifications__new SELECT * FROM notifications');
      db.exec('DROP TABLE notifications');
      db.exec('ALTER TABLE notifications__new RENAME TO notifications');
      for (const i of indexes) db.exec(i);
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('foreign key check failed after widening notice kinds');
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

export type LineRow = {
  id: number;
  name: string;
};

// A project's shipping lines, oldest first. The first time a project is read it gets the
// default list, and any line already typed on a shipment joins it: "MSC" or "ONE" are
// matched to the full name, anything else is added as it is.
export function projectLines(db: DatabaseSync, projectId: number): LineRow[] {
  const read = () => db.prepare('SELECT id, name FROM shipping_lines WHERE project_id = ? ORDER BY id').all(projectId) as LineRow[];
  const have = read();
  if (have.length) return have;
  // Every step is safe to repeat, so this needs no transaction of its own (callers may be in one).
  {
    const add = db.prepare('INSERT OR IGNORE INTO shipping_lines (project_id, name) VALUES (?, ?)');
    for (const name of DEFAULT_LINES) add.run(projectId, name);
    const used = (db.prepare("SELECT DISTINCT site FROM items WHERE project_id = ? AND site != ''").all(projectId) as { site: string }[]).map((r) => r.site);
    const key = (s: string) => s.trim().toLowerCase();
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

export function openDb(file: string): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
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
export function newToken(): string {
  let t = '';
  for (let i = 0; i < 22; i++) t += ALPHABET[randomInt(ALPHABET.length)];
  return t;
}

// A client signs in at /client with their code alone, so the code is what finds their
// link: a new one is never the backup code's digits, nor any link's, client person's or team member's code.
export function newCode(db?: DatabaseSync): string {
  const taken = new Set([adminDigits()]);
  if (db) {
    const has = (t: string) => !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const people = (has('client_people') ? ' UNION SELECT code FROM client_people' : '')
      + (has('team_members') && columns(db, 'team_members').has('code') ? ' UNION SELECT code FROM team_members WHERE code IS NOT NULL' : '');
    for (const r of db.prepare(`SELECT code FROM links WHERE code IS NOT NULL UNION SELECT admin_code FROM projects WHERE admin_code IS NOT NULL${people}`).all() as { code: string }[]) taken.add(r.code);
  }
  let c: string;
  do c = String(randomInt(0, 1000000)).padStart(6, '0'); while (taken.has(c));
  return c;
}

export function adminDigits(): string {
  const d = normaliseCode(process.env.ADMIN_CODE || 'R-200288');
  if (!d) throw new Error('ADMIN_CODE must look like R-123456');
  return d;
}

export function createClientLink(db: DatabaseSync, projectId: number | bigint, { label = 'Client', days = DEFAULT_DAYS } = {}) {
  const token = newToken();
  const code = newCode(db);
  const expiresAt = new Date(Date.now() + days * DAY).toISOString();
  const { lastInsertRowid } = db
    .prepare("INSERT INTO links (project_id, role, token, label, code, expires_at) VALUES (?, 'client', ?, ?, ?, ?)")
    .run(projectId, token, label, code, expiresAt);
  return { id: Number(lastInsertRowid), token, code: `R-${code}`, expiresAt };
}
