// Loads the 10 Oct 2026 multi-site update and prints a first client link and its code.
//   npm run seed            first run only; refuses if a project exists
//   npm run seed -- --reset wipes the database file first
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { rmSync } from 'node:fs';
import { openDb, tx, createClientLink } from './db.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = process.env.DB_FILE || join(root, 'data', 'project-manager.db');
const base = (process.env.BASE_URL || 'http://localhost:5176').replace(/\/$/, '');

if (process.argv.includes('--reset')) {
  for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) rmSync(f, { force: true });
}

const db = openDb(dbFile);
if (db.prepare('SELECT COUNT(*) AS n FROM projects').get().n > 0) {
  console.error('A project already exists. Use `npm run links` to print its links, or `npm run seed -- --reset` to start over.');
  process.exit(1);
}

// [no, site, title, update, stage, work %, submitted for client decision]
const ITEMS = [
  [1, 'Kasulu', 'Digitization of daily work plans', 'Testing with real Kasulu data. OGC team deploys next week.', 'Testing', 95, false],
  [2, 'Kasulu', 'Digitization of fuel distribution', 'Testing with real Kasulu data. OGC team deploys next week.', 'Testing', 95, false],
  [3, 'Kasulu', 'Digitization of auto workshop job cards', 'Testing with real Kasulu data. OGC team deploys next week.', 'Testing', 95, false],
  [4, 'Kasulu', 'Third-party CAN bus data integration', 'Some platforms do not provide third-party API plugins.', 'In progress', 50, false],
  [5, 'Kasulu', 'Live tank monitoring & RFID', 'SCI site visit done; two other quotes received.', 'In progress', 50, false],
  [6, 'Kasulu', 'CCTV & networking infrastructure', 'Internet redone with good reports. CCTV plan due next week.', 'In progress', 50, false],
  [7, 'Kasulu', 'Industrial GSM booster', '10 km booster approx. USD 22,000; cheaper options lack coverage.', 'In progress', 35, false],
  [8, 'Kasulu', 'Radio system for operations & security', 'Engineer visited site; plan expected next week.', 'In progress', 30, false],
  [9, 'Kasulu', 'Procurement of drones', 'Awaiting licensing information from Tanzania.', 'In progress', 20, false],
  [10, 'Kasulu', 'Recruit Operations / Security Manager', 'JD, interview and remuneration done. Awaiting offer letter.', 'Submitted', 90, true],
  [11, 'Kabras', 'Turbine & boiler room cameras', 'Installed and live in the ops room.', 'Complete', 100, false],
  [12, 'Kabras', 'KRA cameras', 'Installed.', 'Complete', 100, false],
  [13, 'Kabras', 'Server room migration', 'Moved to the new server room.', 'Complete', 100, false],
  [14, 'Kabras', 'Warehouse project', 'Final days; on track for completion.', 'In progress', 90, false],
  [15, 'Kabras', 'Kabras improvement plan', 'Started and in progress.', 'In progress', 15, false],
  [16, 'Kabras', 'Shamberere Yard plan', 'Plan completed; awaiting client approval.', 'Submitted', 90, true],
  [17, 'Menengai', 'Radio system', 'Recce complete, LPO issued; moving to installation.', 'In progress', 60, false],
  [18, 'Menengai', 'CCTV camera plan', 'Recce complete; plan awaiting submission.', 'In progress', 40, false],
  [19, 'Menengai', 'Packhouse & RAI MDF installation', 'Equipment in country and ready to install.', 'In progress', 30, false],
  [20, 'Sukari', 'Auto workshop work plan', 'Work plan ready for submission.', 'Ready to submit', 90, false],
  [21, 'Sukari', 'Additional cameras', 'Scopes being received; to be discussed.', 'In progress', 20, false],
  [22, 'Group-wide', 'Group logistics operations room', 'On track for handover at the end of October.', 'In progress', 85, false],
  [23, 'Group-wide', 'Distillery camera improvement plan', 'ISO security policy shared; awaiting security manager feedback.', 'In progress', 25, false],
  [24, 'Group-wide', 'CCTV plans: Olipito, Naitiri, West Kenya weighbridges, Timsales Elburgon, Aquamist Mombasa', 'All camera plans ready; awaiting client approval.', 'Submitted', 90, true],
  [25, 'Group-wide', 'Improvement plan for phase 1 & 2 sites', 'Completed; awaiting client approval.', 'Submitted', 90, true],
  [26, 'Group-wide', 'Asset tagging scope', 'Scope submitted; awaiting client approval.', 'Submitted', 90, true],
  [27, 'Group-wide', 'Service level agreement (SLA)', 'Notes submitted; awaiting client feedback.', 'Submitted', 50, true]
];
const SUBMITTED_AT = '2026-10-10T09:00:00.000Z';

const links = tx(db, () => {
  const { lastInsertRowid: projectId } = db
    .prepare('INSERT INTO projects (title, update_label, source_note) VALUES (?, ?, ?)')
    .run('Multi-site project update', 'Multi-site update · 10 Oct 2026', 'Project update, 10 Oct 2026');

  const insItem = db.prepare(`INSERT INTO items (project_id, no, site, title, info, stage, pct, status, version, submitted_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insEvent = db.prepare(`INSERT INTO events (item_id, version, kind, author, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const [no, site, title, info, stage, pct, sub] of ITEMS) {
    const { lastInsertRowid: id } = insItem.run(projectId, no, site, title, info, stage, pct,
      sub ? 'awaiting' : 'draft', sub ? 1 : 0, sub ? SUBMITTED_AT : null);
    if (sub) insEvent.run(id, 1, 'submitted', 'team', '', SUBMITTED_AT);
  }
  const client = createClientLink(db, projectId, { label: 'RAI Group' });
  const insMessage = db.prepare('INSERT INTO messages (project_id, link_id, author, text, batch, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insMessage.run(projectId, client.id, 'client', 'Could you clarify the proposed yard access points on the Shamberere plan?', 'seed-1', '2026-10-10T10:12:00.000Z');
  insMessage.run(projectId, client.id, 'team', 'We can add an access note to the plan before your review.', 'seed-2', '2026-10-10T10:40:00.000Z');
  return { client };
});

console.log(`Seeded ${ITEMS.length} items.\n`);
console.log(`Client link: ${base}/c/${links.client.token}`);
console.log(`Client code: ${links.client.code} (expires ${links.client.expiresAt.slice(0, 10)})`);
console.log(`\nAdmin: open ${base}/ and enter the admin code (ADMIN_CODE, default R-200288).`);
