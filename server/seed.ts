// Creates the SAS Logistics shipment tracker for RAI and prints RAI's first link and code.
//   npm run seed                      first run only; refuses if a project exists
//   npm run seed -- --sample          also adds a few DEMO shipments, for trying the views
//   npm run seed -- --reset           wipes the database file first
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { rmSync } from 'node:fs';
import { openDb, tx, createClientLink } from './db.ts';
import { STAGES } from './app.ts';
import type { Charge } from '../shared/api.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = process.env.DB_FILE || join(root, 'data', 'sas-shipments.db');
const base = (process.env.BASE_URL || 'http://localhost:5177').replace(/\/$/, '');

if (process.argv.includes('--reset')) {
  for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) rmSync(f, { force: true });
}

const db = openDb(dbFile);
if ((db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n > 0) {
  console.error('A project already exists. Use `npm run links` to print its links, or `npm run seed -- --reset` to start over.');
  process.exit(1);
}

// Demo shipments, clearly marked, so nobody mistakes them for real cargo.
// [shipping line, consignment, stage index, status, start, finish, charges]
// Expected arrival per demo consignment.
const ETAS: Record<string, string> = { 'DEMO-MSK-001': '2026-11-16', 'DEMO-MSK-002': '2026-10-24', 'DEMO-MSC-001': '2026-12-02', 'DEMO-MSC-002': '2026-10-15', 'DEMO-CMA-001': '2026-11-01' };
type Sample = [line: string, consignment: string, stage: number, status: string, start: string, finish: string, charges: Charge[]];
const SAMPLES: Sample[] = [
  ['Maersk', 'DEMO-MSK-001', 3, 'Sailing from Jebel Ali; ETA Dar es Salaam in 9 days.', '2026-10-28', '2026-11-30', []],
  ['Maersk', 'DEMO-MSK-002', 8, 'Assessment received from TRA; awaiting payment confirmation.', '2026-10-05', '2026-11-15',
    [{ name: 'Import duty', amount: 18450000, currency: 'TZS', kind: 'tax' }, { name: 'VAT', amount: 9120000, currency: 'TZS', kind: 'tax' }]],
  ['MSC (Mediterranean Shipping Company)', 'DEMO-MSC-001', 0, 'Container loaded at origin port.', '2026-11-04', '2026-12-10', []],
  ['MSC (Mediterranean Shipping Company)', 'DEMO-MSC-002', 12, 'Delivery order issued; port charges settled by SAS.', '2026-09-20', '2026-11-08',
    [{ name: 'Port storage', amount: 640, currency: 'USD', kind: 'line' }, { name: 'Shipping line D/O fee', amount: 120, currency: 'USD', kind: 'line' }]],
  ['CMA CGM', 'DEMO-CMA-001', 6, 'Documents lodged; waiting for verification slot.', '2026-10-12', '2026-11-20',
    [{ name: 'Agency fee', amount: 350, currency: 'USD', kind: 'line' }]]
];

const link = tx(db, () => {
  const { lastInsertRowid: projectId } = db
    .prepare('INSERT INTO projects (title, update_label, source_note) VALUES (?, ?, ?)')
    .run('RAI shipments', 'Shipment tracker', 'SAS Logistics Ltd');
  if (process.argv.includes('--sample')) {
    const ins = db.prepare(`INSERT INTO items (project_id, no, site, title, info, stage, pct, start_date, finish_date, eta, charges)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    SAMPLES.forEach(([line, consignment, s, info, start, finish, charges], i) => {
      ins.run(projectId, i + 1, line, consignment, info, STAGES[s], Math.round(((s + 1) / STAGES.length) * 100), start, finish, ETAS[consignment], JSON.stringify(charges));
    });
  }
  return createClientLink(db, projectId, { label: 'RAI' });
});

console.log(process.argv.includes('--sample') ? `Seeded ${SAMPLES.length} demo shipments.\n` : 'Created an empty tracker.\n');
console.log(`RAI: sign in at ${base} as a client  (full link ${base}/c/${link.token})`);
console.log(`RAI code: ${link.code} (expires ${link.expiresAt.slice(0, 10)})`);
console.log(`\nSAS team: open ${base}/signin and enter the admin code (ADMIN_CODE, default R-200288).`);
